package sysinfo

import (
	"os"
	"path/filepath"
	"testing"
)

// The zone is named as Go picks local time: TZ when set, else the zone file
// /etc/localtime links to; UTC where Go falls back to it.
func TestZoneName(t *testing.T) {
	dir := t.TempDir()
	link := func(name, target string) string {
		p := filepath.Join(dir, name)
		if err := os.Symlink(target, p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	copied := filepath.Join(dir, "copied")
	if err := os.WriteFile(copied, []byte("TZif"), 0o600); err != nil {
		t.Fatal(err)
	}
	macOS := link("mac", "/var/db/timezone/zoneinfo/America/New_York")
	linux := link("linux", "../usr/share/zoneinfo/Europe/Berlin")
	stray := link("stray", "/opt/zones/Nowhere")
	for _, c := range []struct {
		tz        string
		set       bool
		localtime string
		want      string
	}{
		{"Asia/Tokyo", true, macOS, "Asia/Tokyo"},
		{":Asia/Tokyo", true, macOS, "Asia/Tokyo"},
		{"/usr/share/zoneinfo/Asia/Tokyo", true, macOS, "Asia/Tokyo"},
		{"", true, macOS, "UTC"},
		{"Mars/Olympus", true, macOS, "UTC"},
		{"", false, macOS, "America/New_York"},
		{"", false, linux, "Europe/Berlin"},
		{"", false, filepath.Join(dir, "none"), "UTC"},
		{"", false, copied, ""},
		{"", false, stray, ""},
	} {
		if got := zoneName(c.tz, c.set, c.localtime); got != c.want {
			t.Errorf("TZ %q (set %v), %s: %q, want %q", c.tz, c.set, c.localtime, got, c.want)
		}
	}
}
