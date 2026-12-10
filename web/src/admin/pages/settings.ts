import type { Ctx } from "../app";
import { ApiError, MIN_PASSWORD, ok, paged } from "../../shared/api";
import {
  card,
  confirming,
  copy,
  dangers,
  formEnd,
  grid,
  header,
  saveSwitch,
  setting,
  sheet,
  when,
} from "../common";
import { dialog, errorLine, field, h, input, showError, sub, tag } from "../../shared/dom";
import { bytes } from "../format";
import type { Schemas } from "../../api/client";

function serverCard(ctx: Ctx, s: Schemas["Settings"]) {
  const name = input("text", {
    required: true,
    maxLength: 100,
    value: s.serverName,
    "aria-label": "Server name",
  });
  const status = sub("");
  name.onchange = async () => {
    const serverName = name.value.trim();
    if (!serverName) return void (status.textContent = "A name is required.");
    try {
      Object.assign(s, await ok(ctx.api.PUT("/settings", { body: { serverName } })));
      ctx.renamed(s.serverName);
      status.textContent = "Saved";
    } catch (x) {
      status.textContent = (x as Error).message;
    }
  };
  return card(
    "Server",
    setting(
      "Server name",
      "Shown beside the logo in every app, and where people sign in",
      status,
      name,
    ),
  );
}

function profilesCard(ctx: Ctx, s: Schemas["Settings"]) {
  const status = sub("");
  const sw = h("input", {
    type: "checkbox",
    role: "switch",
    "aria-label": "Gravatar",
    checked: !!s.gravatar,
    onchange: async () => {
      try {
        Object.assign(
          s,
          await ok(
            ctx.api.PUT("/settings", {
              body: { serverName: s.serverName, gravatar: sw.checked },
            }),
          ),
        );
        status.textContent = "Saved";
      } catch (x) {
        sw.checked = !sw.checked;
        status.textContent = (x as Error).message;
      }
    },
  }) as HTMLInputElement;
  return card("Profiles", setting("Gravatar", null, status, sw));
}

type Draw = (sourcesNote?: string, keyNote?: string) => void;

const pick = (label: string, value: string, options: [string, string][]) =>
  h(
    "select.in",
    { "aria-label": label },
    ...options.map(([v, text]) => h("option", { value: v, selected: v === value }, text)),
  ) as HTMLSelectElement;

const READ_AHEADS: Record<number, string> = {
  30: "30 seconds",
  60: "1 minute",
  120: "2 minutes",
  300: "5 minutes",
  600: "10 minutes",
};

/** A menu row for one numeric setting, saved as it changes. */
function menuRow(
  ctx: Ctx,
  s: Schemas["Settings"],
  key: "readAheadSeconds" | "maxTranscodes" | "transcodeCacheCapBytes",
  label: string,
  caption: string | null,
  values: number[],
  text: (n: number) => string,
) {
  const status = sub("");
  const now = s[key];
  // A value saved through the API that the menu lacks shows as it is.
  const menu = pick(
    label,
    String(now),
    (values.includes(now) ? values : [now, ...values]).map((n) => [String(n), text(n)]),
  );
  menu.onchange = async () => {
    try {
      Object.assign(
        s,
        await ok(
          ctx.api.PUT("/settings", {
            body: {
              serverName: s.serverName,
              [key]: Number(menu.value),
            },
          }),
        ),
      );
      status.textContent = "Saved";
    } catch (x) {
      menu.value = String(s[key]);
      status.textContent = (x as Error).message;
    }
  };
  return setting(label, caption, status, menu);
}

function transcodingCard(ctx: Ctx, s: Schemas["Settings"]) {
  return card(
    "Transcoding",
    menuRow(
      ctx,
      s,
      "maxTranscodes",
      "Simultaneous transcodes",
      "Video streams converted at once. Streams beyond this wait.",
      [1, 2, 3, 4, 5, 6, 7, 8],
      String,
    ),
    menuRow(
      ctx,
      s,
      "transcodeCacheCapBytes",
      "Cache limit",
      `Converted video kept on disk. Past this, the oldest idle streams are deleted. ${bytes(s.storage.transcodeCacheBytes)} used now.`,
      [5e9, 10e9, 20e9, 50e9, 100e9],
      bytes,
    ),
    menuRow(
      ctx,
      s,
      "readAheadSeconds",
      "Read-ahead",
      null,
      Object.keys(READ_AHEADS).map(Number),
      (n) => READ_AHEADS[n] ?? `${n} seconds`,
    ),
  );
}

function sourcesRow(ctx: Ctx, s: Schemas["Settings"], draw: Draw, note: string) {
  const m = s.metadata;
  const status = sub(note);
  const source = pick("Metadata source", m.source ?? "local", [
    ["local", "Local"],
    ["remote", "Remote"],
  ]);
  const mode = pick("Metadata mode", m.mode ?? "only", [
    ["only", "Only"],
    ["preferred", "Preferred"],
  ]);
  source.onchange = mode.onchange = async () => {
    try {
      Object.assign(
        s,
        await ok(
          ctx.api.PUT("/settings", {
            body: {
              serverName: s.serverName,
              metadataSource: source.value as Schemas["MetadataSource"],
              metadataMode: mode.value as Schemas["MetadataMode"],
            },
          }),
        ),
      );
      draw("Saved");
    } catch (x) {
      status.textContent = (x as Error).message;
    }
  };
  const remote = m.source === "remote" || m.mode === "preferred";
  return h(
    "div",
    setting("Source", null, status, h("div.row", source, mode)),
    remote && !m.tmdbConfigured
      ? h(
          "p.sub",
          "No TMDB key is set, so movies and TV have only local data. Music and YouTube need no key.",
        )
      : null,
  );
}

/** The TMDB row: the key is only ever sent, never shown; the server says whether one is set. */
function tmdbRow(ctx: Ctx, s: Schemas["Settings"], draw: Draw, note: string) {
  const on = s.metadata.tmdbConfigured;
  const localOnly =
    (s.metadata.source ?? "local") === "local" && (s.metadata.mode ?? "only") === "only";
  const err = errorLine();
  err.id = `e-${Math.random().toString(36).slice(2, 8)}`;
  const key = input("password", {
    "aria-label": "TMDB API key",
    "aria-describedby": err.id,
    autocomplete: "off",
    maxLength: 256,
    placeholder: on ? "New key" : "API key",
  });
  const save = async (tmdbKey: string) => {
    try {
      Object.assign(
        s,
        await ok(
          ctx.api.PUT("/settings", {
            body: { serverName: s.serverName, tmdbKey },
          }),
        ),
      );
      draw("", tmdbKey ? "Saved" : "Removed");
    } catch (x) {
      const fe = x instanceof ApiError ? x.fields.find((f) => f.field === "tmdbKey") : undefined;
      if (fe) key.setAttribute("aria-invalid", "true");
      showError(err, fe?.message ?? (x as Error).message);
    }
  };
  return setting(
    "TMDB",
    on
      ? "Movies and TV: titles, ratings, cast and artwork"
      : "Paste an API key from your TMDB account settings.",
    note ? sub(note) : null,
    on ? tag("Key set", "ok") : tag("Not configured", "err"),
    h(
      "form",
      {
        onsubmit: (e: Event) => {
          e.preventDefault();
          key.removeAttribute("aria-invalid");
          const v = key.value.trim();
          if (!v) return showError(err, "Enter a key.");
          showError(err);
          void save(v);
        },
      },
      h(
        "div.row",
        key,
        h("button.ib.p", { type: "submit" }, "Save"),
        on ? h("button.ib", { type: "button", onclick: () => save("") }, "Remove key") : null,
      ),
      err,
      localOnly ? h("p.sub", "Not used while metadata is Local only.") : null,
    ),
  );
}

/** Both metadata rows, drawn again after either saves, since each row's note reads the other's setting. */
function metadataRows(ctx: Ctx, s: Schemas["Settings"]) {
  const box = h("div");
  const draw: Draw = (sourcesNote = "", keyNote = "") =>
    box.replaceChildren(sourcesRow(ctx, s, draw, sourcesNote), tmdbRow(ctx, s, draw, keyNote));
  draw();
  return box;
}

const SENT = [
  [["Invite"], ": the join link, to a new adult's address"],
  [["Password reset"], ': adds "Forgot password?" to sign-in; the link sets a new password'],
  [["Friend request", "profile offer"], ": only to an address that already has an account here"],
] as const;

/**
 * Email: the switch alone while off. Switched on, its rows show at once; it is saved on only once
 * a host and From are filled in, which the server needs to send.
 */
function emailCard(ctx: Ctx, s: Schemas["Settings"]) {
  const box = h("div");
  const switchStatus = sub("");
  const err = errorLine();
  const text = (label: string, value = "", props = {}) =>
    input("text", { "aria-label": label, autocomplete: "off", value, ...props });
  const host = text("Mail server host", s.email.host, { placeholder: "smtp.example.com" });
  const port = text("Port", String(s.email.port), { inputMode: "numeric", maxLength: 5 });
  port.classList.add("port");
  const encryption = pick("Encryption", s.email.encryption, [
    ["tls", "TLS"],
    ["starttls", "STARTTLS"],
  ]);
  const username = text("Username", s.email.username);
  const password = input("password", { "aria-label": "Password", autocomplete: "new-password" });
  const from = text("From", s.email.from, { type: "email", placeholder: "tv@example.com" });
  const ready = () => !!host.value.trim() && !!from.value.trim();
  const pending = () =>
    (switchStatus.textContent =
      sw.checked && !s.email.enabled ? "Fill in the mail server and From to start sending." : "");
  // The password is never served: the field only says whether one is saved.
  const placeholder = () =>
    (password.placeholder = s.email.passwordSet ? "Saved. Type to replace." : "");
  /** Saves email, and turns sending on once switched on and ready. */
  const save = async (email: Schemas["EmailSettingsInput"]) => {
    if (sw.checked && !s.email.enabled && ready()) email = { ...email, enabled: true };
    Object.assign(
      s,
      await ok(ctx.api.PUT("/settings", { body: { serverName: s.serverName, email } })),
    );
    placeholder();
    pending();
  };
  const row = (
    label: string,
    caption: string | null,
    controls: (HTMLInputElement | HTMLSelectElement)[],
    email: () => Schemas["EmailSettingsInput"] | null,
  ) => {
    const status = sub("");
    for (const c of controls)
      c.onchange = async () => {
        const e = email();
        if (!e) return;
        try {
          await save(e);
          status.textContent = "Saved";
        } catch (x) {
          status.textContent = (x as Error).message;
        }
      };
    return setting(
      label,
      caption,
      status,
      controls.length > 1 ? h("div.row", ...controls) : controls[0],
    );
  };
  const sw = saveSwitch("Send email", s.email.enabled, err, async (on) => {
    draw();
    if (on && !ready()) return void pending();
    if (on || s.email.enabled) await save({ enabled: on });
    switchStatus.textContent = "Saved";
  });
  const sent = sub("");
  const test = h(
    "button.ib",
    {
      type: "button",
      onclick: async () => {
        sent.textContent = "";
        try {
          await ok(ctx.api.POST("/settings/email/test"));
          sent.textContent = "Sent. Check your inbox.";
        } catch (x) {
          sent.textContent = (x as Error).message;
        }
      },
    },
    "Send Test Email",
  );
  const rows = () => [
    row("Mail server", "Your provider's SMTP host and port", [host, port], () => ({
      host: host.value.trim(),
      port: Number(port.value),
    })),
    row("Encryption", "TLS for port 465, STARTTLS for 587", [encryption], () => ({
      encryption: encryption.value as Schemas["EmailEncryption"],
    })),
    row("Username", null, [username], () => ({ username: username.value.trim() })),
    row(
      "Password",
      "An app password from your provider. Stored on the server and never shown again.",
      [password],
      () => {
        const v = password.value;
        password.value = "";
        return v ? { password: v } : null;
      },
    ),
    row("From", "The address people see", [from], () => ({ from: from.value.trim() })),
    setting(
      "Test",
      `Sends one message to your own address, ${ctx.me.account.email ?? ctx.me.account.name}`,
      sent,
      test,
    ),
    setting(
      "What gets sent",
      null,
      h(
        "ul.sub",
        ...SENT.map(([kinds, what]) =>
          h("li", ...kinds.flatMap((k, i) => [i ? " and " : "", h("b", k)]), what),
        ),
      ),
    ),
    ...(s.publicUrl
      ? []
      : [h("p.warn", "Links in email need a public address. Set RABBIT_EARS_URL.")]),
  ];
  const draw = () =>
    box.replaceChildren(
      setting(
        "Send email",
        "Invites, password resets, friend requests and profile offers. Off: nothing is ever sent.",
        switchStatus,
        sw,
      ),
      err,
      ...(sw.checked ? rows() : []),
    );
  placeholder();
  draw();
  return card("Email", box);
}

function passwordForm(ctx: Ctx, done: () => void, cancel: () => void) {
  const current = input("password", { required: true, autocomplete: "current-password" });
  const next = input("password", { required: true, autocomplete: "new-password" });
  const again = input("password", { required: true, autocomplete: "new-password" });
  const err = errorLine();
  return h(
    "form.stack.narrow",
    {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (next.value.length < MIN_PASSWORD)
          return showError(err, `Use at least ${MIN_PASSWORD} characters.`);
        if (next.value !== again.value) return showError(err, "The passwords do not match.");
        try {
          await ok(
            ctx.api.PUT("/me/password", {
              body: { currentPassword: current.value, newPassword: next.value },
            }),
          );
          done();
        } catch (x) {
          showError(err, (x as Error).message);
        }
      },
    },
    field("Current password", current),
    field("New password", next, `At least ${MIN_PASSWORD} characters`),
    field("Confirm new password", again),
    err,
    h(
      "div.row",
      h("button.ib.p", { type: "submit" }, "Change password"),
      h("button.ib", { type: "button", onclick: cancel }, "Cancel"),
    ),
  );
}

function adminCard(ctx: Ctx) {
  const slot = h("div");
  const idle = (note = `Signed in as ${ctx.me.account.email ?? ctx.me.account.name}`) =>
    slot.replaceChildren(
      setting(
        "Password",
        note,
        h(
          "button.ib",
          {
            onclick: () =>
              slot.replaceChildren(
                passwordForm(
                  ctx,
                  () => idle("Password changed. Your other devices are signed out."),
                  () => idle(),
                ),
              ),
          },
          "Change password",
        ),
      ),
    );
  idle();
  return card("Admin account", slot);
}

type ApiKey = Schemas["ApiKey"];

const ACCESS: [Schemas["ApiKeyAccess"], string, string][] = [
  ["read", "Read only", "Can see what you can see. Cannot change or play anything."],
  ["write", "Read and write", "Can do what an adult can do in the apps."],
  ["admin", "Admin", "Can also manage users, libraries, tasks and settings."],
];
const EXPIRES: [string, string][] = [
  ["", "Never"],
  ["30", "In 30 days"],
  ["90", "In 90 days"],
  ["365", "In 1 year"],
];
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
const expired = (k: ApiKey) => !!k.expiresAt && Date.parse(k.expiresAt) <= Date.now();

/** The secret of a key just made or rotated, which the server never shows again. */
function secretDialog(secret: string) {
  const btn = h("button.ib", { type: "button" }, "Copy");
  btn.onclick = () => {
    void copy(secret);
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = "Copy"), 2000);
  };
  const { box, close } = dialog("Copy your key now");
  box.append(
    h(
      "p.sub",
      "This is the only time it is shown. Send it as ",
      h("span.path", "Authorization: Bearer …"),
    ),
    h("p.path.secret", secret),
    h("div.end", btn, h("button.ib.p", { type: "button", onclick: close }, "Done")),
  );
}

function newKeyDialog(ctx: Ctx, reload: () => Promise<void>) {
  const name = input("text", { required: true, maxLength: 100 });
  const radios = ACCESS.map(
    ([value], i) =>
      h("input", { type: "radio", name: "access", value, checked: i === 0 }) as HTMLInputElement,
  );
  const expires = pick("Expires", "", EXPIRES);
  const err = errorLine();
  const { box, close } = dialog("New API Key");
  box.append(
    h(
      "form.stack",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const days = Number(expires.value);
          try {
            const made = await ok(
              ctx.api.POST("/api-keys", {
                body: {
                  name: name.value.trim(),
                  access: radios.find((r) => r.checked)!.value as Schemas["ApiKeyAccess"],
                  expiresAt: days
                    ? new Date(Date.now() + days * 86_400_000).toISOString()
                    : undefined,
                },
              }),
            );
            close();
            secretDialog(made.secret);
            await reload();
          } catch (x) {
            showError(err, (x as Error).message);
          }
        },
      },
      field("Name", name),
      h(
        "div.field",
        { role: "radiogroup", "aria-labelledby": "k-access" },
        h("span.lb", { id: "k-access" }, "Access"),
        ...ACCESS.map(([, label, what], i) =>
          h("label.check", radios[i], h("span", label, h("br"), sub(what))),
        ),
      ),
      field("Expires", expires),
      h(
        "p.sub",
        "No key can change passwords or PINs, approve a TV sign-in, delete accounts, or make other keys.",
      ),
      err,
      formEnd(close, "Create Key"),
    ),
  );
}

function keySheet(ctx: Ctx, k: ApiKey, reload: () => Promise<void>) {
  const [, access] = ACCESS.find(([v]) => v === k.access) ?? [k.access, k.access];
  const path = { params: { path: { apiKeyId: k.id } } };
  const gone = expired(k);
  const { box, close } = sheet(`Edit ${k.name}`);
  box.append(
    setting("Access", null, tag(access, k.access === "admin" ? "warn" : "")),
    setting("Created by", null, sub(k.accountName)),
    setting(
      "Expires",
      null,
      sub(k.expiresAt ? (gone ? `Expired ${day(k.expiresAt)}` : day(k.expiresAt)) : "Never"),
    ),
    setting("Last used", null, when(k.lastUsedAt)),
    h("div.end", h("button.ib.p", { type: "button", onclick: close }, "Close")),
    dangers(
      gone
        ? null
        : setting(
            "Rotate this key",
            "It gets a new secret and the current one stops working at once. Its name, access and expiry stay the same.",
            confirming(
              "Rotate",
              `${k.name} gets a new key and the current one stops working at once. Its name, access and expiry stay the same.`,
              async () => {
                const made = await ok(ctx.api.POST("/api-keys/{apiKeyId}/rotate", path));
                close();
                secretDialog(made.secret);
                await reload();
              },
              false,
            ),
          ),
      setting(
        gone ? "Delete this key" : "Revoke this key",
        gone ? "Remove the expired key." : "Anything using it stops working at once.",
        confirming(
          gone ? "Delete" : "Revoke",
          gone ? `Delete ${k.name}?` : `Revoke ${k.name}? Anything using it stops working at once.`,
          async () => {
            await ok(ctx.api.DELETE("/api-keys/{apiKeyId}", path));
            close();
            await reload();
          },
        ),
      ),
    ),
  );
}

async function apiKeysCard(ctx: Ctx) {
  const list = h("div");
  const reload = async () => {
    const keys = await paged((offset) =>
      ok(ctx.api.GET("/api-keys", { params: { query: { limit: 200, offset } } })),
    );
    const names = new Map<ApiKey, HTMLElement>();
    const t = grid<ApiKey>(
      [
        {
          name: "Name",
          cell: (k) => {
            const b = h("b", k.name);
            names.set(k, b);
            return b;
          },
        },
        {
          name: "Access",
          cell: (k) =>
            tag(
              ACCESS.find(([v]) => v === k.access)?.[1] ?? k.access,
              k.access === "admin" ? "warn" : "",
            ),
          sort: (k) => ACCESS.findIndex(([v]) => v === k.access),
        },
        { name: "Created by", cell: (k) => k.accountName },
        {
          name: "Expires",
          cell: (k) =>
            k.expiresAt ? (expired(k) ? `Expired ${day(k.expiresAt)}` : day(k.expiresAt)) : "Never",
          sort: (k) => (k.expiresAt ? Date.parse(k.expiresAt) : Number.MAX_SAFE_INTEGER),
        },
        {
          name: "Last used",
          cell: (k) => when(k.lastUsedAt),
          sort: (k) => (k.lastUsedAt ? Date.parse(k.lastUsedAt) : 0),
        },
        {
          name: "",
          cell: (k) =>
            h(
              "span",
              h("button.ib", { type: "button", onclick: () => keySheet(ctx, k, reload) }, "Edit"),
            ),
        },
      ],
      keys,
      "No API keys yet.",
    );
    for (const [k, b] of names) b.closest("tr")?.classList.toggle("expired", expired(k));
    list.replaceChildren(t.el);
  };
  await reload();
  const c = card(
    "API keys",
    sub("A key lets a script or another app use this server as you, without your password."),
    list,
  );
  c.querySelector("h2")!.append(
    h("button.ib", { type: "button", onclick: () => newKeyDialog(ctx, reload) }, "New API Key"),
  );
  return c;
}

/** Facts the server reads at start-up or detects; none can change here. */
function aboutCard(ctx: Ctx, s: Schemas["Settings"]) {
  const { storage: st, hardware: hw } = s;
  const fromEnv = (name: string, value: string) => [h("span.path", name), sub(value)];
  return card(
    "About this server",
    setting("Version", null, sub(`Rabbit Ears ${ctx.health.version}`)),
    setting("Port", null, ...fromEnv("RABBIT_EARS_PORT", String(s.port))),
    setting("Public address", null, ...fromEnv("RABBIT_EARS_URL", s.publicUrl ?? "Not set")),
    setting("Database", null, ...fromEnv("RABBIT_EARS_DB", s.databasePath)),
    setting(
      "Data folder",
      "Caches, artwork and thumbnails",
      ...fromEnv("RABBIT_EARS_DATA", s.dataDir),
    ),
    setting(
      "Disk",
      "The volume holding the data folder",
      sub(`${bytes(st.diskFreeBytes)} free of ${bytes(st.diskTotalBytes)}`),
    ),
    setting("Processor", null, sub(`${hw.cpuModel} · ${hw.cores} cores`)),
    setting("Memory", null, sub(bytes(hw.memoryBytes))),
    setting(
      "Video encoder",
      "Detected when the server starts",
      hw.videoToolbox ? tag("Apple VideoToolbox", "ok") : tag("Software only", "warn"),
    ),
  );
}

export async function settings(ctx: Ctx): Promise<HTMLElement[]> {
  const { api } = ctx;
  const [s, attribution, keys] = await Promise.all([
    ok(api.GET("/settings")),
    ok(api.GET("/attribution")),
    apiKeysCard(ctx),
  ]);
  const danger = card(
    "Danger zone",
    setting(
      "Clear transcode cache",
      "Deletes converted segments and extracted subtitles. Streams playing now keep theirs; everything else is converted again when played.",
      confirming("Clear cache", "Clear the transcode cache?", async () => {
        await ok(api.DELETE("/transcode-cache"));
        return "Cleared";
      }),
    ),
    setting(
      "Refresh all metadata",
      null,
      confirming("Refresh all", "Refresh metadata for every item?", async () => {
        await ok(api.POST("/metadata/refresh"));
        return "Queued";
      }),
    ),
  );
  danger.classList.add("danger");
  return [
    header("Settings", "Changes save as you make them"),
    serverCard(ctx, s),
    profilesCard(ctx, s),
    transcodingCard(ctx, s),
    emailCard(ctx, s),
    card(
      "Metadata sources",
      metadataRows(ctx, s),
      h(
        "p.sub",
        attribution.text,
        " ",
        /^https?:\/\//i.test(attribution.url)
          ? h(
              "a",
              { href: attribution.url, target: "_blank", rel: "noreferrer" },
              attribution.provider,
            )
          : attribution.provider,
      ),
    ),
    adminCard(ctx),
    keys,
    danger,
    aboutCard(ctx, s),
  ];
}
