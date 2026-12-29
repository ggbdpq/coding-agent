//go:build !windows

package kernel

// 无系统密钥服务时与 tcode 的本地文件策略一致，仅由当前用户读写。
func ProtectAPIKey(key string) (string, error)   { return key, nil }
func UnprotectAPIKey(key string) (string, error) { return key, nil }
