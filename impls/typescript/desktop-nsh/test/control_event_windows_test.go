// 在独立且隐藏的控制台中验证真实 CTRL_C_EVENT。只允许本测试及其 CLI 在场。
// 从 desktop-nsh 目录执行 go test -count=1 -v test/control_event_windows_test.go。
package signal_test

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

func TestWindowsInterrupt(t *testing.T) {
	if name := os.Getenv("CONTROL_TEST_CLI"); name == "gcode" || name == "tcode" {
		checkInterrupt(t, name)
		return
	}
	for _, name := range []string{"tcode", "gcode"} {
		t.Run(name, func(t *testing.T) {
			child := exec.Command(os.Args[0], "-test.run=^TestWindowsInterrupt$", "-test.v")
			child.Env = append(os.Environ(), "CONTROL_TEST_CLI="+name)
			child.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x10} // CREATE_NEW_CONSOLE
			child.Stdout, child.Stderr = os.Stdout, os.Stderr
			if err := child.Run(); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func checkInterrupt(t *testing.T, name string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	disconnected := make(chan struct{}, 3)
	var calls atomic.Int32
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"FIRST_TEXT\"}}]}\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			disconnected <- struct{}{}
		case <-ctx.Done():
		}
	}))
	defer model.Close()
	exe := os.Getenv("GCODE_EXE")
	if exe == "" {
		exe = "../.nsh/gcode.exe"
	}
	var args []string
	if name == "tcode" {
		var err error
		exe, err = exec.LookPath("node.exe")
		if err != nil {
			t.Fatal(err)
		}
		entry := os.Getenv("TCODE_ENTRY")
		if entry == "" {
			entry = "../../bin/tcode.js"
		}
		entry, err = filepath.Abs(entry)
		if err != nil {
			t.Fatal(err)
		}
		args = []string{entry}
	}
	exe, err := filepath.Abs(exe)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(ctx, exe, args...)
	dir := t.TempDir()
	cmd.Dir = dir
	cmd.Env = []string{"HOME=" + dir, "USERPROFILE=" + dir, "SystemRoot=" + os.Getenv("SystemRoot"),
		"PATH=" + os.Getenv("PATH"), "TEMP=" + dir, "TMP=" + dir}
	prefix := strings.ToUpper(name)
	cmd.Env = append(cmd.Env, prefix+"_DATA_DIR="+filepath.Join(dir, "data"), prefix+"_KEYSTORE=off",
		prefix+"_BASE_URL="+model.URL, prefix+"_MODEL=offline", prefix+"_API_KEY=fixture")
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if cmd.ProcessState == nil {
			cancel()
			cmd.Wait()
		}
	}()
	reader := bufio.NewReader(stdout)
	until := func(word string) {
		var b strings.Builder
		for !strings.HasSuffix(b.String(), word) {
			r, _, err := reader.ReadRune()
			if err != nil {
				t.Fatalf("%s 等待 %s 时退出 %v", name, word, err)
			}
			b.WriteRune(r)
		}
	}
	start := func() {
		until(name + "❯")
		fmt.Fprintln(in, "等待中断")
		until("FIRST_TEXT")
	}
	stopped := func() {
		select {
		case <-disconnected:
		case <-ctx.Done():
			t.Fatal("没有取消在途 HTTP 请求")
		}
		until("本轮已中止")
	}
	start()
	fmt.Fprintln(in, "\x03")
	var expected int32 = 1
	if name == "gcode" {
		stopped()
		t.Log("Go 管道 Ctrl+C 字节已取消第一轮")
		start()
		expected++
	} else {
		select {
		case <-disconnected:
			t.Fatal("TS 管道行为改变，请重新核对")
		case <-time.After(time.Second):
			t.Log("TS 管道 Ctrl+C 字节发出后 1 秒内未触发取消")
		}
	}
	kernel := syscall.NewLazyDLL("kernel32.dll")
	// 子进程先启动，再由测试助手忽略自身 Ctrl+C，避免子进程继承忽略属性。
	if ok, _, err := kernel.NewProc("SetConsoleCtrlHandler").Call(0, 1); ok == 0 {
		t.Fatal(err)
	}
	var pids [3]uint32
	count, _, _ := kernel.NewProc("GetConsoleProcessList").Call(uintptr(unsafe.Pointer(&pids[0])), 3)
	a, b := int(pids[0]), int(pids[1])
	if count != 2 || !(a == os.Getpid() && b == cmd.Process.Pid || b == os.Getpid() && a == cmd.Process.Pid) {
		t.Fatal("控制台不满足隔离条件，未投递信号")
	}
	if ok, _, err := kernel.NewProc("GenerateConsoleCtrlEvent").Call(0, 0); ok == 0 {
		t.Fatal(err)
	}
	stopped()
	until(name + "❯")
	fmt.Fprintln(in, "/exit")
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != expected {
		t.Fatalf("收到 %d 次模型请求，期望 %d 次", calls.Load(), expected)
	}
	t.Logf("%s 真实 CTRL_C_EVENT 断开请求后返回提示符，/exit 退出 0", name)
}
