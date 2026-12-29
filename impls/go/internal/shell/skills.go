package shell

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"gcode/internal/core"
)

var skillName = regexp.MustCompile(`^[\pL\pN_-][\pL\pN _.-]{0,99}\.md$`)

func (s *webServer) skillDir(scope string) string {
	cfg := s.app.Config
	if scope == "global" {
		return filepath.Join(cfg.GocodeDir, "skills")
	}
	if cfg.Workspace == "" {
		return ""
	}
	return filepath.Join(cfg.Workspace, ".gcode", "skills")
}

func (s *webServer) listSkills() []extraMap {
	result := []extraMap{}
	for _, scope := range []string{"global", "project"} {
		if dir := s.skillDir(scope); dir != "" {
			for _, skill := range core.DiscoverSkills([]string{dir}) {
				skill["scope"] = scope
				result = append(result, skill)
			}
		}
	}
	return result
}

func (s *webServer) skillRoute(method string, body extraMap) (int, any) {
	if method == "POST" && s.busy {
		return webError(409, "任务运行期间不能修改技能")
	}
	name, scope := webText(body, "name"), webText(body, "scope")
	if scope != "global" && scope != "project" {
		return webError(400, "技能范围须为 global 或 project")
	}
	dir := s.skillDir(scope)
	if dir == "" {
		return webError(400, "请先选择项目")
	}
	if !skillName.MatchString(name) || !filepath.IsLocal(name) {
		return webError(400, "技能名称须为 .md 文件名，不能含目录")
	}
	for _, p := range []string{filepath.Dir(dir), dir} {
		info, err := os.Lstat(p)
		if err != nil && !os.IsNotExist(err) {
			return s.extraFailure(500, err)
		}
		if info != nil && info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			return webError(400, "技能目录不能是符号链接")
		}
	}
	path := filepath.Join(dir, name)
	info, err := os.Lstat(path)
	if err != nil && !os.IsNotExist(err) {
		return s.extraFailure(500, err)
	}
	if info != nil && !info.Mode().IsRegular() {
		return webError(400, "技能文件须为普通文件")
	}
	const limit = 256 << 10
	if method == "GET" {
		if info == nil {
			return webError(404, "技能不存在")
		}
		if info.Size() > limit {
			return webError(400, "技能正文超过 256KB，无法在设置中编辑")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return s.extraFailure(500, err)
		}
		return 200, extraMap{"name": name, "content": string(data)}
	}
	content := webText(body, "content")
	if strings.TrimSpace(content) == "" || len(content) > limit {
		return webError(400, "技能正文须为非空文本，且不超过 256KB")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return s.extraFailure(500, err)
	}
	if err := webWrite(path, []byte(content)); err != nil {
		return s.extraFailure(500, err)
	}
	return s.changed()
}
