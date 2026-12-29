package kernel

import (
	"os"
	"path/filepath"
	"testing"
)

func TestEmptyDesktopConfigIsSetup(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("GCODE_DATA_DIR", dir)
	for _, key := range []string{"GCODE_API_KEY", "GCODE_MODEL", "GCODE_BASE_URL"} {
		t.Setenv(key, "")
	}
	cfg, err := LoadWebConfig(true)
	if err != nil || cfg.ConfigError != "" || cfg.APIKey != "" {
		t.Fatalf("空配置应展示设置引导，err=%v", err)
	}
	if _, err := LoadConfig(); err == nil {
		t.Fatal("普通 CLI 仍应提示缺少配置")
	}
	if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err = LoadWebConfig(true)
	if err != nil || !cfg.InvalidFile || cfg.ConfigError == "" {
		t.Fatal("损坏的配置应展示错误")
	}
}

func TestEndpointOverrideRequiresFreshKey(t *testing.T) {
	d := t.TempDir()
	t.Setenv("GCODE_DATA_DIR", d)
	t.Setenv("GCODE_API_KEY", "")
	t.Setenv("GCODE_BASE_URL", "http://127.0.0.1:8133")
	t.Setenv("GCODE_MODEL", "fixture")
	if err := os.WriteFile(filepath.Join(d, "config.json"), []byte(`{"baseUrl":"http://127.0.0.1:8123","apiKey":"old-fixture"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadConfig(); err == nil {
		t.Fatal("覆盖端点后必须提供该端点的密钥")
	}
	cfg, err := LoadWebConfig(true)
	if err != nil || cfg.APIKey != "" || cfg.ConfigError == "" {
		t.Fatalf("桌面端应提示重新输入密钥，err=%v", err)
	}
	t.Setenv("GCODE_API_KEY", "new-fixture")
	cfg, err = LoadConfig()
	if err != nil || cfg.APIKey != "new-fixture" {
		t.Fatalf("新端点密钥未生效 %v", err)
	}
}
func TestDataDirAndLimits(t *testing.T) {
	d := t.TempDir()
	t.Setenv("GCODE_DATA_DIR", d)
	t.Setenv("GCODE_BASE_URL", "http://127.0.0.1")
	t.Setenv("GCODE_API_KEY", "fixture")
	t.Setenv("GCODE_MODEL", "test")
	cfg, err := LoadConfig()
	if err != nil || cfg.GocodeDir != d {
		t.Fatalf("隔离数据目录未生效 %v", err)
	}
}
