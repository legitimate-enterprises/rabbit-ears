package discovery

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestInstanceNames(t *testing.T) {
	long := strings.Repeat("é", 100)
	for in, want := range map[string]string{"Den": "Den", "": fallbackName, "  \r\n": fallbackName, "Living\nroom": "Living room", long: long[:62]} {
		if got := instance(in); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}

// fakeDNSSD logs each registration's pid and bracketed arguments, then
// lingers like dns-sd.
func fakeDNSSD(t *testing.T) (bin, log string) { return fakeTool(t, "dns-sd") }

// fakeTool is fakeDNSSD under the name tool.
func fakeTool(t *testing.T, tool string) (bin, log string) {
	t.Helper()
	dir := t.TempDir()
	bin, log = filepath.Join(dir, tool), filepath.Join(dir, "calls")
	script := "#!/bin/sh\necho $$ >> " + log + ".pids\nprintf '<%s>' \"$@\" >> " + log + "\necho >> " + log + "\nexec sleep 30\n"
	//nolint:gosec // a fake tool must be executable
	if err := os.WriteFile(bin, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

// pids returns the pids the fake tool recorded, and kills any still running
// when the test ends.
func pids(t *testing.T, log string) []int {
	t.Helper()
	b, _ := os.ReadFile(log + ".pids") //nolint:gosec // test temp path
	var out []int
	for _, f := range strings.Fields(string(b)) {
		pid, err := strconv.Atoi(f)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
		out = append(out, pid)
	}
	return out
}

func alive(pid int) bool { return !errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) }

// calls waits for at least want registrations and returns them.
func calls(t *testing.T, log string, want int) []string {
	t.Helper()
	for range 200 {
		b, _ := os.ReadFile(log) //nolint:gosec // test temp path
		if lines := strings.Split(strings.TrimSpace(string(b)), "\n"); len(lines) >= want && lines[0] != "" {
			return lines
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("fewer than %d registrations", want)
	return nil
}

func TestAdvertiseRegistersAndFollowsTheNameAndID(t *testing.T) {
	bin, log := fakeDNSSD(t)
	var mu sync.Mutex
	current, currentID := "Den", ""
	name := func() string { mu.Lock(); defer mu.Unlock(); return current }
	id := func() string { mu.Lock(); defer mu.Unlock(); return currentID }
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); Advertise(ctx, []string{bin}, 8484, name, id, 20*time.Millisecond) }()

	// Before first run the server has no id.
	if got := calls(t, log, 1)[0]; got != "<-R><Den><_rabbit-ears._tcp><.><8484>" {
		t.Fatalf("%q", got)
	}
	mu.Lock()
	currentID = "01a251d4-6613-7b27-a7b0-3f7f994e167a"
	mu.Unlock()
	if got := calls(t, log, 2)[1]; got != "<-R><Den><_rabbit-ears._tcp><.><8484><id=01a251d4-6613-7b27-a7b0-3f7f994e167a>" {
		t.Fatalf("%q", got)
	}
	mu.Lock()
	current = `Bo's "den" $HOME`
	mu.Unlock()
	if got := calls(t, log, 3)[2]; got != `<-R><Bo's "den" $HOME><_rabbit-ears._tcp><.><8484><id=01a251d4-6613-7b27-a7b0-3f7f994e167a>` {
		t.Fatalf("%q", got)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Advertise did not stop with its context")
	}
	for _, pid := range pids(t, log) {
		if alive(pid) {
			t.Errorf("dns-sd %d outlived Advertise", pid)
		}
	}
}

// Without dns-sd, Avahi's tool registers, its TXT record after the port.
func TestAdvertiseFallsBackToAvahi(t *testing.T) {
	bin, log := fakeTool(t, "avahi-publish-service")
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		Advertise(ctx, []string{"no-such-dns-sd", bin}, 8484, func() string { return "Den" }, func() string { return "abc" }, time.Hour)
	}()
	if got := calls(t, log, 1)[0]; got != "<Den><_rabbit-ears._tcp><8484><id=abc>" {
		t.Fatalf("%q", got)
	}
	cancel()
	<-done
}

func TestArgs(t *testing.T) {
	for _, c := range []struct {
		path, id string
		want     []string
	}{
		{"/usr/bin/dns-sd", "abc", []string{"-R", "Den", Service, ".", "8484", "id=abc"}},
		{"/usr/bin/dns-sd", "", []string{"-R", "Den", Service, ".", "8484"}},
		{"/usr/bin/avahi-publish-service", "abc", []string{"Den", Service, "8484", "id=abc"}},
		{"/usr/bin/avahi-publish-service", "", []string{"Den", Service, "8484"}},
	} {
		if got := args(c.path, "Den", 8484, c.id); !slices.Equal(got, c.want) {
			t.Errorf("%s %q: %q", c.path, c.id, got)
		}
	}
}

// helperTool names the fake tool when the test binary runs as a server
// that TestAdvertiserDiesWithTheServer kills.
const helperTool = "DISCOVERY_HELPER_TOOL"

func TestAdvertiserDiesWithTheServer(t *testing.T) {
	if bin := os.Getenv(helperTool); bin != "" {
		Advertise(context.Background(), []string{"no-such-dns-sd", bin}, 8484, func() string { return "Den" }, func() string { return "abc" }, time.Hour)
		return
	}
	for _, tool := range Tools {
		t.Run(tool, func(t *testing.T) {
			bin, log := fakeTool(t, tool)
			//nolint:gosec // re-executes this test binary
			server := exec.Command(os.Args[0], "-test.run=^TestAdvertiserDiesWithTheServer$")
			server.Env = append(os.Environ(), helperTool+"="+bin)
			if err := server.Start(); err != nil {
				t.Fatal(err)
			}
			if got := calls(t, log, 1)[0]; !strings.HasSuffix(got, "<id=abc>") {
				t.Fatalf("%q", got)
			}
			advertiser := pids(t, log)[0]
			if err := server.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			_ = server.Wait()
			for range 300 {
				if !alive(advertiser) {
					return
				}
				time.Sleep(10 * time.Millisecond)
			}
			t.Fatalf("%s %d outlived the killed server", tool, advertiser)
		})
	}
}

// The real tools, where installed, publish the id where a browser reads it.
func TestRealToolsPublishTheID(t *testing.T) {
	if testing.Short() {
		t.Skip("registers on the real network")
	}
	lookups := map[string][]string{
		"dns-sd":                {"dns-sd", "-L", "", Service, "local"},
		"avahi-publish-service": {"avahi-browse", "--resolve", "--parsable", "--terminate", Service},
	}
	for _, tool := range Tools {
		t.Run(tool, func(t *testing.T) {
			lookup := lookups[tool]
			if _, err := exec.LookPath(tool); err != nil {
				t.Skip(tool + " is not installed")
			}
			if _, err := exec.LookPath(lookup[0]); err != nil {
				t.Skip(lookup[0] + " is not installed")
			}
			n, id := "Rabbit Ears test "+strconv.Itoa(os.Getpid()), "id-"+strconv.Itoa(os.Getpid())
			if lookup[2] == "" {
				lookup[2] = n
			}
			ctx, cancel := context.WithCancel(context.Background())
			done := make(chan struct{})
			go func() {
				defer close(done)
				Advertise(ctx, []string{tool}, 8484, func() string { return n }, func() string { return id }, time.Hour)
			}()
			defer func() { cancel(); <-done }()
			for range 20 {
				lctx, stop := context.WithTimeout(ctx, 2*time.Second)
				//nolint:gosec // a fixed lookup tool
				out, _ := exec.CommandContext(lctx, lookup[0], lookup[1:]...).Output()
				stop()
				if strings.Contains(string(out), "id="+id) {
					return
				}
			}
			t.Fatal("no browser saw the id")
		})
	}
}

func TestAdvertiseWithoutTheToolReturns(t *testing.T) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		Advertise(context.Background(), []string{"no-such-dns-sd", "no-such-avahi"}, 1, func() string { return "" }, func() string { return "" }, time.Hour)
	}()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("kept waiting for a tool that is not there")
	}
}
