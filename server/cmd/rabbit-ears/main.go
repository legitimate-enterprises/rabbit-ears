// Command rabbit-ears runs the Rabbit Ears media server.
package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/rabbitears-media/server/server/api"
	"github.com/rabbitears-media/server/server/internal/account"
	"github.com/rabbitears-media/server/server/internal/collection"
	"github.com/rabbitears-media/server/server/internal/db"
	"github.com/rabbitears-media/server/server/internal/discovery"
	"github.com/rabbitears-media/server/server/internal/edition"
	"github.com/rabbitears-media/server/server/internal/genre"
	"github.com/rabbitears-media/server/server/internal/gravatar"
	"github.com/rabbitears-media/server/server/internal/httpapi"
	"github.com/rabbitears-media/server/server/internal/item"
	"github.com/rabbitears-media/server/server/internal/library"
	"github.com/rabbitears-media/server/server/internal/live"
	"github.com/rabbitears-media/server/server/internal/logstore"
	"github.com/rabbitears-media/server/server/internal/mediafile"
	"github.com/rabbitears-media/server/server/internal/musicbrainz"
	"github.com/rabbitears-media/server/server/internal/person"
	"github.com/rabbitears-media/server/server/internal/playback"
	"github.com/rabbitears-media/server/server/internal/replica"
	"github.com/rabbitears-media/server/server/internal/review"
	"github.com/rabbitears-media/server/server/internal/scan"
	"github.com/rabbitears-media/server/server/internal/seekpreview"
	"github.com/rabbitears-media/server/server/internal/serverinfo"
	"github.com/rabbitears-media/server/server/internal/service"
	"github.com/rabbitears-media/server/server/internal/task"
	"github.com/rabbitears-media/server/server/internal/tmdb"
	"github.com/rabbitears-media/server/server/internal/transcode"
	"github.com/rabbitears-media/server/server/internal/uid"
	"github.com/rabbitears-media/server/server/internal/webui"
	"github.com/rabbitears-media/server/server/internal/youtube"
)

const defaultPort = "8477"

// routes puts the API under its prefix and the web client everywhere else,
// so an unknown API path stays a JSON 404 instead of loading a page.
func routes(api http.Handler, site fs.FS) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/api/", api)
	mux.Handle("/", webui.Handler(site))
	return mux
}

// listenAddr reads RABBIT_EARS_PORT; the default avoids 8096 (Jellyfin's).
func listenAddr() string {
	port := os.Getenv("RABBIT_EARS_PORT")
	if port == "" {
		port = defaultPort
	}
	return ":" + port
}

// dbPath reads RABBIT_EARS_DB, else uses the per-user application support
// folder.
func dbPath() (string, error) {
	if p := os.Getenv("RABBIT_EARS_DB"); p != "" {
		return p, nil
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "Rabbit Ears", "rabbit-ears.db"), nil
}

// dataDir reads RABBIT_EARS_DATA, the home of the metadata cache, posters,
// chapter thumbnails and seek previews; it defaults beside the database.
func dataDir(dbFile string) string {
	if p := os.Getenv("RABBIT_EARS_DATA"); p != "" {
		return p
	}
	return filepath.Dir(dbFile)
}

// publicURL reads RABBIT_EARS_URL, the address the server is reached at from
// outside its network, and returns it as scheme://host in lower case with no
// default port; empty when unset. Links handed to other devices are built on
// it, so one that is not exactly a scheme and a host is refused.
func publicURL() (string, error) {
	raw := os.Getenv("RABBIT_EARS_URL")
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Hostname() == "" || strings.HasSuffix(u.Host, ":") ||
		!strings.EqualFold(strings.TrimSuffix(raw, "/"), u.Scheme+"://"+u.Host) {
		return "", fmt.Errorf("RABBIT_EARS_URL must be http:// or https:// and a host, with no path, such as https://media.example.com: got %q", raw)
	}
	port := map[string]string{"http": ":80", "https": ":443"}[u.Scheme]
	return u.Scheme + "://" + strings.TrimSuffix(strings.ToLower(u.Host), port), nil
}

// startScanning runs the scheduler and file watcher until ctx ends, and
// reports each finished loop on wg. While client has no TMDB key, metadata
// runs skip TMDB, and while the metadata settings use no remote data they
// call no provider.
func startScanning(ctx context.Context, wg *sync.WaitGroup, d *sql.DB, client *tmdb.Client, data string, stations, smart, discover, requests func(context.Context) (string, error),
	events *live.Hub, engine *transcode.Manager, paces *task.Paces) error {
	if !client.Enabled() {
		logstore.Log("server").Info("No TMDB key is set; no metadata will be fetched from TMDB until one is saved in Settings")
	}
	libs, info := library.New(d), serverinfo.New(d)
	sc := scan.New(scan.Config{Libraries: libs, Items: item.New(d), Files: mediafile.New(d), Editions: edition.New(d), Genres: genre.New(d),
		People: person.New(d), Provider: client,
		Collections: collection.New(d), Music: musicbrainz.New(musicbrainz.Config{CacheDir: filepath.Join(data, "cache", "musicbrainz")}),
		ImageDir: filepath.Join(data, "images"), ThumbDir: filepath.Join(data, "thumbnails"),
		Previews: seekpreview.New(d), PreviewDir: filepath.Join(data, "previews"), YouTube: youtube.New(d),
		Avatars: youtube.NewAvatars(filepath.Join(data, "cache", "youtube")), Settings: info, Reviews: review.New(d),
		Bounds: func(ctx context.Context, f *mediafile.File) error {
			_, err := engine.BoundsAhead(ctx, f)
			return err
		}})
	runner := scan.NewRunner(sc, task.New(d))
	runner.Stations, runner.Smart, runner.Discover, runner.Requests, runner.Events, runner.Paces = stations, smart, discover, requests, events, paces
	runner.Purge = func(context.Context) (string, error) { return replica.Purge(d, time.Now()) }
	runner.Paused = func() bool {
		i, err := info.Get()
		return err == nil && i.TasksPaused
	}
	w, err := scan.NewWatcher(libs, func(id uid.ID) {
		if err := runner.Trigger(id); err != nil {
			logstore.Log("scan").Warn("Watch trigger failed", "err", err)
		}
	}, 30*time.Second)
	if err != nil {
		return err
	}
	runner.Watch = w
	wg.Add(2)
	go func() { defer wg.Done(); w.Run(ctx) }()
	go func() { defer wg.Done(); runner.Run(ctx) }()
	return nil
}

// startDiscovery answers the UDP discovery datagram on addr, the HTTP
// listen address, until ctx ends. A port it cannot bind is logged and
// skipped: clients with Bonjour or a typed address still find the server.
func startDiscovery(ctx context.Context, wg *sync.WaitGroup, addr string, name func() string) {
	_, p, _ := net.SplitHostPort(addr)
	port, _ := strconv.Atoi(p)
	conn, err := net.ListenPacket("udp", addr)
	if err != nil {
		logstore.Log("server").Warn("Discovery is off: could not listen for UDP on "+addr, "err", err)
		return
	}
	wg.Add(1)
	subnets, named := discovery.Cached(time.Minute, playback.InterfaceSubnets), discovery.Cached(10*time.Second, name)
	local := func(ip net.IP) bool { return playback.SameLAN(ip, subnets(), true) }
	go func() { defer wg.Done(); discovery.Serve(ctx, conn, port, named, local) }()
}

// startBonjour advertises the HTTP port, server name and id as
// _rabbit-ears._tcp until ctx ends, for clients that browse instead of
// broadcasting.
func startBonjour(ctx context.Context, wg *sync.WaitGroup, addr string, name, id func() string) {
	_, p, _ := net.SplitHostPort(addr)
	port, _ := strconv.Atoi(p)
	wg.Add(1)
	go func() { defer wg.Done(); discovery.Advertise(ctx, discovery.Tools, port, name, id, 10*time.Second) }()
}

// every runs fn each interval until ctx ends.
func every(ctx context.Context, interval time.Duration, fn func()) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			fn()
		}
	}
}

// air tells the event stream, second by second, of the programs that came
// on or ended on any station.
// shortcut: reads the schedule every second, sleep to the next program's edge if that costs.
func air(ctx context.Context, s *service.StationService) {
	last := s.Now()
	every(ctx, time.Second, func() {
		now := s.Now()
		if err := s.Aired(last, now); err != nil {
			logstore.Log("server").Warn("Could not announce what is on air", "err", err)
		}
		last = now
	})
}

// reap ends sessions without a position report for staleAfter, freeing
// their encoders and transcode slots.
func reap(ctx context.Context, p *service.PlaybackService) {
	const staleAfter = 30 * time.Minute
	every(ctx, time.Minute, func() {
		if err := p.Reap(time.Now().Add(-staleAfter)); err != nil {
			logstore.Log("playback").Warn("Could not reap stale sessions", "err", err)
		}
	})
}

// clean removes expired downloads and the conversions and files nobody
// needs, hourly, whether or not a conversion is being made.
func clean(ctx context.Context, d *service.DownloadService) {
	every(ctx, time.Hour, func() {
		if err := d.Clean(time.Now()); err != nil {
			logstore.Log("transcode").Error("Downloads not cleaned up", "err", err)
		}
	})
}

// expire deletes expired friend requests, profile offers and password
// resets hourly, so they leave replicas too; until then every read leaves
// them out.
func expire(ctx context.Context, f *service.FriendService, o *service.OfferService, a *service.AuthService) {
	every(ctx, time.Hour, func() {
		if _, err := f.Expire(); err != nil {
			logstore.Log("server").Warn("Could not delete expired friend requests", "err", err)
		}
		if _, err := o.Expire(); err != nil {
			logstore.Log("server").Warn("Could not delete expired profile offers", "err", err)
		}
		if _, err := a.ExpireResets(); err != nil {
			logstore.Log("server").Warn("Could not delete expired password resets", "err", err)
		}
	})
}

// forget drops the sign-in limit's failures once they leave its window, so
// sources that never return do not stay in memory.
func forget(ctx context.Context, a *service.AuthService) {
	every(ctx, service.SignInWindow, a.Prune)
}

const resetPasswordUsage = "rabbit-ears reset-password <email>"

// resetPassword gives the adult with the email in args a temporary password
// and prints it: the way back in for an admin locked out of every device.
func resetPassword(args []string, out io.Writer) error {
	if len(args) != 1 {
		return errors.New("usage: " + resetPasswordUsage)
	}
	path, err := dbPath()
	if err != nil {
		return err
	}
	d, err := db.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	doc, err := api.GetSpec()
	if err != nil {
		return err
	}
	if err := replica.Migrate(d, doc.Info.Version); err != nil {
		return err
	}
	a, err := account.New(d).ByEmail(args[0])
	if errors.Is(err, db.ErrNotFound) {
		return fmt.Errorf("no account has the email %s", args[0])
	}
	if err != nil {
		return err
	}
	temp := service.TemporaryPassword()
	if _, err := service.NewAuthService(d).SetPassword(a, temp, nil, nil); err != nil {
		return err
	}
	_, err = fmt.Fprintf(out, "Temporary password for %s: %s\nSign in with it, then choose a new one under Password.\n", a.Name, temp)
	return err
}

// newServer serves the configured address. ReadTimeout bounds reading a
// request, body included, and never an outgoing stream. No WriteTimeout: it
// would cut films served whole. Every request's context ends with ctx, so
// held polls answer at shutdown instead of holding the drain to its deadline.
func newServer(ctx context.Context, h http.Handler) *http.Server {
	return &http.Server{Addr: listenAddr(), Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		BaseContext: func(net.Listener) context.Context { return ctx }}
}

// shutdownTimeout bounds how long open requests get to finish after a signal.
const shutdownTimeout = 5 * time.Second

const usage = `Usage:
  rabbit-ears                         Start the server
  ` + resetPasswordUsage + `  Give the adult account with <email> a temporary password and print it
  rabbit-ears --help, -h              Print this help
  rabbit-ears --version, -V           Print the version

Environment:
  RABBIT_EARS_PORT      TCP port for HTTP and HTTPS, and UDP port for discovery (default 8477)
  RABBIT_EARS_DB        Database file (default Rabbit Ears/rabbit-ears.db in the user config folder)
  RABBIT_EARS_DATA      Folder for caches, images, thumbnails and previews (default the database's folder)
  RABBIT_EARS_URL       Address reached from outside the network, such as https://media.example.com (default none).
                        A reverse proxy on this host must set X-Forwarded-For to the visitor's address.
  RABBIT_EARS_TMDB_KEY  TMDB API key used while none is saved in Settings (default none)
  RABBIT_EARS_TMDB_URL  TMDB API address, for a test stand-in (default https://api.themoviedb.org/3)
  RABBIT_EARS_DEVELOPMENT  1 marks a development server, as make run does, in its apps (default unset)
`

// command acts on args, the arguments after the program name, and returns
// the exit code, or serve when the server should start instead. Only no
// arguments at all serves, so a mistyped option never starts a second server.
func command(args []string, stdout, stderr io.Writer) (code int, serve bool) {
	if len(args) == 0 {
		return 0, true
	}
	if args[0] == "reset-password" {
		if len(args) == 2 && (args[1] == "--help" || args[1] == "-h") {
			_, _ = fmt.Fprintln(stdout, "Usage: "+resetPasswordUsage)
			return 0, false
		}
		if err := resetPassword(args[1:], stdout); err != nil {
			_, _ = fmt.Fprintln(stderr, "rabbit-ears reset-password:", err)
			return 1, false
		}
		return 0, false
	}
	unknown := func(arg string) (int, bool) {
		_, _ = fmt.Fprintf(stderr, "rabbit-ears: unknown argument %q\nRun 'rabbit-ears --help' for usage.\n", arg)
		return 2, false
	}
	if len(args) > 1 {
		return unknown(args[1])
	}
	switch args[0] {
	case "--help", "-h":
		_, _ = fmt.Fprint(stdout, usage)
		return 0, false
	case "--version", "-V":
		doc, err := api.GetSpec()
		if err != nil {
			_, _ = fmt.Fprintln(stderr, "rabbit-ears:", err)
			return 1, false
		}
		_, _ = fmt.Fprintln(stdout, "rabbit-ears", doc.Info.Version)
		return 0, false
	}
	return unknown(args[0])
}

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	if code, serve := command(os.Args[1:], os.Stdout, os.Stderr); !serve {
		os.Exit(code)
	}
	if err := run(); err != nil {
		slog.Error("rabbit-ears stopped", "err", err)
		os.Exit(1)
	}
}

// run serves until SIGINT or SIGTERM, then stops accepting, drains requests,
// stops the scheduler, watcher and discovery responder, kills running
// encoders and closes the database, in that order.
func run() error {
	public, err := publicURL()
	if err != nil {
		return err
	}
	// The port is the one-instance lock: taken first, so a second start
	// fails before it kills the running server's encoders or clears its
	// caches.
	ln, err := net.Listen("tcp", listenAddr())
	if err != nil {
		return err
	}
	defer func() { _ = ln.Close() }()
	path, err := dbPath()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	d, err := db.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = d.Close() }()
	// The server and its API are one release with one version; the spec
	// states it.
	doc, err := api.GetSpec()
	if err != nil {
		return err
	}
	version := doc.Info.Version
	if err := replica.Migrate(d, version); err != nil {
		return err
	}
	logs := logstore.NewWriter(logstore.New(d))
	// Deferred after the database's close, so it flushes first.
	defer logs.Close()
	slog.SetDefault(slog.New(logstore.NewHandler(slog.NewTextHandler(os.Stderr, nil), logs, slog.LevelInfo)))
	log := logstore.Log("server")

	svc := service.New(d)
	data := dataDir(path)
	db.DataDir = data
	// Encoders, conversions' among them, never outlive the process that
	// started them, nor do segments.
	cache := filepath.Join(data, "transcode")
	svc.Downloads.Dir = filepath.Join(data, "cache", "downloads")
	for _, dir := range []string{cache, svc.Downloads.Dir} {
		if err := transcode.KillOrphans(dir); err != nil {
			return err
		}
	}
	// Snapshots are rebuilt on demand; one from before a restart may hold
	// a release's schema no longer served.
	svc.Sync.Dir = filepath.Join(data, "cache", "sync")
	for _, dir := range []string{cache, svc.Sync.Dir} {
		if err := os.RemoveAll(dir); err != nil {
			return err
		}
	}
	// A server set up before its identity existed gains it at this start.
	if _, err := svc.Server.ID(); err != nil && !errors.Is(err, db.ErrNotFound) {
		return err
	}
	if _, err := svc.Server.Key(); err != nil && !errors.Is(err, db.ErrNotFound) {
		return err
	}
	maxVideo, cacheCap, err := svc.Server.TranscodeLimits()
	if err != nil {
		return err
	}
	svc.Playback.Engine = transcode.New(transcode.Config{Root: cache, MaxVideo: maxVideo, CacheCap: cacheCap, Files: mediafile.New(d)})
	client := tmdb.New(tmdb.Config{BaseURL: os.Getenv("RABBIT_EARS_TMDB_URL"), CacheDir: filepath.Join(data, "cache", "tmdb")})
	svc.DataDir, svc.TMDB.Client, svc.TMDB.FallbackKey = data, client, os.Getenv("RABBIT_EARS_TMDB_KEY")
	svc.Port, svc.DatabasePath, svc.PublicURL = ln.Addr().(*net.TCPAddr).Port, path, public
	svc.Development = os.Getenv("RABBIT_EARS_DEVELOPMENT") == "1"
	if err := svc.TMDB.Load(); err != nil {
		return err
	}
	svc.Items.Images, svc.Items.ImageDir = client, filepath.Join(data, "images")
	svc.Items.DiscoverDir = filepath.Join(data, "cache", "discover-images")
	svc.Requests.Titles = client
	svc.Discover.Source, svc.Discover.Images = client, client
	svc.Discover.ImageDir, svc.Discover.ResponseDir = svc.Items.DiscoverDir, filepath.Join(data, "cache", "tmdb")
	svc.Avatars = gravatar.New(filepath.Join(data, "cache", "gravatar"))
	svc.Channels.IdentDir = filepath.Join(data, "cache", "idents")
	defer svc.Playback.Engine.Close()
	defer svc.Channels.Close()
	h, err := httpapi.NewHandler(version, svc)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var bg sync.WaitGroup
	bg.Add(7)
	go func() { defer bg.Done(); reap(ctx, svc.Playback) }()
	go func() { defer bg.Done(); forget(ctx, svc.Auth) }()
	go func() { defer bg.Done(); clean(ctx, svc.Downloads) }()
	go func() { defer bg.Done(); expire(ctx, svc.Friends, svc.Offers, svc.Auth) }()
	go func() { defer bg.Done(); air(ctx, svc.Stations) }()
	go func() { defer bg.Done(); svc.Downloads.Run(ctx) }()
	go func() { defer bg.Done(); svc.Webhooks.Run(ctx) }()
	if err := startScanning(ctx, &bg, d, client, data, svc.Channels.Schedule, svc.Smart.Run, svc.Discover.Refresh, svc.Requests.Reconcile, svc.Events, svc.Playback.Engine, svc.Tasks.Paces); err != nil {
		stop()
		bg.Wait()
		return err
	}
	serverName := func() string {
		info, err := svc.Server.Get()
		if err != nil {
			return ""
		}
		return info.Name
	}
	startDiscovery(ctx, &bg, listenAddr(), serverName)
	serverID := func() string {
		id, err := svc.Server.ID()
		if err != nil {
			return ""
		}
		return id.String()
	}
	startBonjour(ctx, &bg, listenAddr(), serverName, serverID)
	srv := newServer(ctx, routes(h, webui.Site()))
	log.Info("rabbit-ears "+version+" listening on "+srv.Addr, "database", path)
	served := make(chan error, 1)
	go func() { served <- serveBoth(srv, ln, tlsConfig(svc.Server.Key)) }()

	select {
	case err = <-served:
		stop()
	case <-ctx.Done():
		log.Info("Shutting down")
		sctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		defer cancel()
		if err = srv.Shutdown(sctx); err != nil {
			_ = srv.Close() // streams still open after the deadline are cut
		}
		if errors.Is(err, context.DeadlineExceeded) {
			err = nil
		}
	}
	bg.Wait()
	return err
}
