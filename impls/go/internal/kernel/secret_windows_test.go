package kernel

import "testing"

func TestDesktopDPAPI(t *testing.T) {
	t.Setenv("GCODE_KEYSTORE", "")
	original := "测试-key"
	encrypted, err := ProtectAPIKey(original)
	if err != nil || encrypted == original {
		t.Fatal("密钥未被保护", err)
	}
	got, err := UnprotectAPIKey(encrypted)
	if err != nil || got != original {
		t.Fatal("无法恢复密钥", err)
	}
	if _, err = UnprotectAPIKey(encrypted + "!"); err == nil {
		t.Fatal("接受损坏的密文")
	}
}
