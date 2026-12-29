package shell

import (
	"context"
	"gcode/internal/kernel"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDesktopGuards(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	app := &kernel.App{Config: &kernel.Config{GocodeDir: t.TempDir(), Desktop: true}, Registry: kernel.NewRegistry(), Yolo: &kernel.YoloRef{}, PlanMode: &kernel.YoloRef{}}
	s := newWebServer(ctx, app)
	for _, tc := range []struct {
		host, origin, path, data string
		want                     int
	}{
		{"evil.example", "", "state", "", 403}, {"localhost", "null", "state", "", 403},
		{"localhost", "", "state", "", 200}, {"localhost", "", "send", "[]", 400},
		{"localhost", "", "send", "{}", 409}, {"localhost", "", "permission", "{}", 404},
		{"localhost", "", "config", strings.Repeat(" ", 1024*1024) + "{}", 400},
		{"localhost", "", "runtime/prepare", "{}", 200}, {"localhost", "", "runtime/prepare", "{}", 409},
		{"localhost", "", "memory", "{}", 409}, {"localhost", "", "runtime/cancel", "{}", 200},
		{"localhost", "", "memory", "{}", 400},
	} {
		method := "GET"
		if tc.data != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, "http://"+tc.host+s.prefix+tc.path, strings.NewReader(tc.data))
		req.Header.Set("Origin", tc.origin)
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s: %d want %d", tc.path, rec.Code, tc.want)
		}
	}
	req := httptest.NewRequest("GET", "http://localhost/t/wrong/state", nil)
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != 404 {
		t.Fatal("unauthenticated state")
	}
}
