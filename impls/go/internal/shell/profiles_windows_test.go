package shell

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gcode/internal/kernel"
)

// 真实 DPAPI 只处理本测试的假值，不写 Windows 凭证管理器。
func TestWindowsProfilesAtRest(t *testing.T) {
	s := extraFixture(t)
	t.Setenv("GCODE_KEYSTORE", "")
	file := filepath.Join(s.app.Config.GocodeDir, "config.json")
	id := extraReq(t, s, "model-profiles/save", extraMap{"name": "one", "model": "first", "baseUrl": "http://127.0.0.1:1", "apiKey": "private-test-value-one"}, 200)["state"].(extraMap)["activeModelProfileId"]
	other := extraReq(t, s, "model-profiles/save", extraMap{"name": "two", "model": "second", "baseUrl": "http://127.0.0.1:2", "apiKey": "private-test-value-two"}, 200)["state"].(extraMap)["activeModelProfileId"]
	read := func() extraMap {
		t.Helper()
		data, err := os.ReadFile(file)
		if err != nil || strings.Contains(string(data), "private-test-value") {
			t.Fatal("profile credential stored in plaintext")
		}
		var disk extraMap
		if err := json.Unmarshal(data, &disk); err != nil {
			t.Fatal(err)
		}
		return disk
	}
	disk := read()
	cfg := *s.app.Config
	key, err := kernel.UnprotectAPIKey(webText(disk, "apiKey"))
	if err != nil || key != "private-test-value-two" {
		t.Fatal("active credential not protected")
	}
	cfg.APIKey = key
	app := &kernel.App{Config: &cfg, Registry: s.app.Registry, Yolo: &kernel.YoloRef{}, PlanMode: &kernel.YoloRef{}}
	restored := newWebServer(t.Context(), app)
	extraReq(t, restored, "model-profiles/select", extraMap{"id": id}, 200)
	if app.Config.APIKey != "private-test-value-one" || app.Config.Model != "first" {
		t.Fatal("wrong credential on selection")
	}
	extraReq(t, restored, "model-profiles/delete", extraMap{"id": other}, 200)
	disk = read()
	if len(extraList(disk["modelProfiles"])) != 1 {
		t.Fatal("credential record not removed")
	}
	extraList(disk["modelProfiles"])[0]["apiKey"] = webText(disk, "apiKey") + "!"
	data, _ := json.Marshal(disk)
	if err := webWrite(file, data); err != nil {
		t.Fatal(err)
	}
	broken := newWebServer(t.Context(), &kernel.App{Config: app.Config, Registry: app.Registry, Yolo: &kernel.YoloRef{}, PlanMode: &kernel.YoloRef{}})
	if extraReq(t, broken, "state", nil, 200)["ready"] != false {
		t.Fatal("invalid DPAPI not reported")
	}
	extraReq(t, broken, "preferences", extraMap{"theme": "dark"}, 500)
	if after, _ := os.ReadFile(file); string(after) != string(data) {
		t.Fatal("corrupt profiles overwritten")
	}
}
