package sysinfo

import (
	"errors"
	"io/fs"
	"os"
	"strings"
	"time"
)

// TimeZone is the IANA name of the zone the server keeps local time in, as
// Go chose it at start-up; empty when that zone has no name to give, as
// when /etc/localtime is a copy rather than a link into a zoneinfo tree.
func TimeZone() string {
	tz, set := os.LookupEnv("TZ")
	return zoneName(tz, set, "/etc/localtime")
}

// zoneName follows Go's choice of local time: TZ when set, UTC when it is
// empty or names no zone; else the zone file localtime links to, UTC when
// there is none.
func zoneName(tz string, set bool, localtime string) string {
	name := strings.TrimPrefix(tz, ":")
	if !set {
		link, err := os.Readlink(localtime)
		if errors.Is(err, fs.ErrNotExist) {
			return "UTC"
		} else if err != nil {
			return ""
		}
		name = link
	}
	if _, rest, ok := strings.Cut(name, "zoneinfo/"); ok {
		name = rest
	}
	if _, err := time.LoadLocation(name); name == "" || err != nil {
		if set {
			return "UTC"
		}
		return ""
	}
	return name
}
