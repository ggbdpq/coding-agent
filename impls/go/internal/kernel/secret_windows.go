package kernel

import (
	"encoding/base64"
	"errors"
	"os"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

// Windows 用户级 DPAPI。密文与配置同一次落盘，更新失败不会导致旧配置引用新密钥。
const protectedPrefix = "gcode:dpapi:v1:"

var crypt32 = syscall.NewLazyDLL("crypt32.dll")

func protectBlob(input []byte, procedure string) ([]byte, error) {
	type blob struct {
		size uint32
		data *byte
	}
	if len(input) == 0 {
		return nil, errors.New("密钥数据为空")
	}
	in := blob{uint32(len(input)), &input[0]}
	var out blob
	ok, _, _ := crypt32.NewProc(procedure).Call(uintptr(unsafe.Pointer(&in)), 0, 0, 0, 0, 1, uintptr(unsafe.Pointer(&out)))
	runtime.KeepAlive(input)
	if ok == 0 {
		return nil, errors.New("Windows 用户密钥保护操作失败")
	}
	defer syscall.LocalFree(syscall.Handle(unsafe.Pointer(out.data)))
	return append([]byte(nil), unsafe.Slice(out.data, out.size)...), nil
}

func ProtectAPIKey(key string) (string, error) {
	if key == "" || os.Getenv("GCODE_KEYSTORE") == "off" {
		return key, nil
	}
	b, err := protectBlob([]byte(key), "CryptProtectData")
	if err != nil {
		return "", err
	}
	return protectedPrefix + base64.StdEncoding.EncodeToString(b), nil
}

func UnprotectAPIKey(key string) (string, error) {
	if !strings.HasPrefix(key, protectedPrefix) {
		return key, nil
	}
	b, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(key, protectedPrefix))
	if err != nil {
		return "", errors.New("无效的密钥数据")
	}
	raw, err := protectBlob(b, "CryptUnprotectData")
	return string(raw), err
}
