package discovery

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
)

// Service is the Bonjour type the server advertises, with the HTTP port in
// the record and the server name as the instance name.
const Service = "_rabbit-ears._tcp"

// fallbackName stands in before first run, when the server has no name.
const fallbackName = "Rabbit Ears"

// maxInstance is the longest a DNS-SD instance name may be, in bytes.
const maxInstance = 63

// instance turns a server name into a valid instance name.
func instance(name string) string {
	name = strings.TrimSpace(strings.NewReplacer("\r", " ", "\n", " ").Replace(name))
	if name == "" {
		return fallbackName
	}
	for len(name) > maxInstance {
		_, size := utf8.DecodeLastRuneInString(name)
		name = name[:len(name)-size]
	}
	return name
}

// Advertise registers the server over Bonjour through the platform's
// dns-sd tool until ctx ends. The registration lives as long as the tool
// runs, so it is restarted when it exits and, every interval, when the
// server name has changed. A missing tool is logged and leaves the UDP
// responder and typed addresses.
func Advertise(ctx context.Context, bin string, port int, name func() string, every time.Duration) {
	path, err := exec.LookPath(bin)
	if err != nil {
		logstore.Log("discovery").Warn("Bonjour is off: dns-sd was not found", "err", err)
		return
	}
	for ctx.Err() == nil {
		register(ctx, path, port, instance(name()), name, every)
		select {
		case <-ctx.Done():
		case <-time.After(every):
		}
	}
}

// leash runs its arguments as a command that is terminated once fd 3 reaches
// end of file, which happens when every holder of the pipe's write end has
// closed it or died. A background job's stdin is /dev/null, hence fd 3.
const leash = `"$@" 3<&- &
pid=$!
{ read -r _ <&3; kill "$pid"; } &
watcher=$!
wait "$pid"
kill "$watcher"`

// register runs one dns-sd registration of n until it exits, ctx ends or
// the name changes. dns-sd runs on a leash held by this process, so it stops
// however the server exits, and has stopped by the time register returns.
func register(ctx context.Context, path string, port int, n string, name func() string, every time.Duration) {
	rctx, cancel := context.WithCancel(ctx)
	defer cancel()
	r, w, err := os.Pipe()
	if err != nil {
		logstore.Log("discovery").Warn("Bonjour registration failed to start", "err", err)
		return
	}
	defer func() { _ = w.Close() }()
	//nolint:gosec // path is dns-sd and the arguments are a server name and a port
	cmd := exec.CommandContext(rctx, "/bin/sh", "-c", leash, "sh", path, "-R", n, Service, ".", strconv.Itoa(port))
	cmd.ExtraFiles = []*os.File{r}
	cmd.Cancel = w.Close
	cmd.WaitDelay = 5 * time.Second
	err = cmd.Start()
	_ = r.Close()
	if err != nil {
		logstore.Log("discovery").Warn("Bonjour registration failed to start", "err", err)
		return
	}
	exited := make(chan struct{})
	go func() { _ = cmd.Wait(); close(exited) }()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-exited:
			return
		case <-t.C:
			if instance(name()) != n {
				cancel()
				<-exited
				return
			}
		case <-ctx.Done():
			<-exited
			return
		}
	}
}
