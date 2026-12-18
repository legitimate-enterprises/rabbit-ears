// An extension's page: the module it serves is imported, its element mounted in this pane, and
// handed the host it works through (the admin host contract, version 1).
import { useEffect, useRef, useState } from "react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Navigate, useNavigate, useParams } from "react-router";
import { API_BASE } from "@rabbit-ears/core";
import { tokens } from "@rabbit-ears/web-ui";
import { Sub } from "../components/common";
import { extensionsQuery } from "../extensions";
import { useAdmin } from "../session";

export interface ExtensionHost {
  version: 1;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  path: string;
  navigate(path: string): void;
}

/** How long the module may take to load and define its element. */
export const LOAD_MS = 10_000;

const trim = (path: string) => path.replace(/^\/+/, "");

export const makeHost = (slug: string, path: string, go: (to: string) => void): ExtensionHost => ({
  version: 1,
  fetch(p, init) {
    const headers = new Headers(init?.headers);
    const token = tokens.get();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(`${API_BASE}/ext/${slug}/api/${trim(p)}`, { ...init, headers });
  },
  path,
  navigate: (p) => go(`/x/${slug}/${trim(p)}`),
});

/** The import of an extension's module; tests stand in for it, as jsdom cannot load one. */
export const loader = {
  import: (url: string): Promise<unknown> => import(/* @vite-ignore */ url),
};

type ExtElement = HTMLElement & { host?: ExtensionHost };

function Mounted({ slug, entry, path }: { slug: string; entry: string; path: string }) {
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  const pane = useRef<HTMLDivElement>(null);
  const el = useRef<ExtElement>(null);
  const host = useRef<ExtensionHost>(null);
  // A new object on each change, so the extension sees the path move; the element stays.
  useEffect(() => {
    host.current = makeHost(slug, path, (to) => void navigate(to));
    try {
      if (el.current) el.current.host = host.current;
    } catch {
      setFailed(true); // eslint-disable-line react-hooks/set-state-in-effect
    }
  }, [slug, path, navigate]);
  useEffect(() => {
    let live = true;
    const fail = () => {
      if (!live) return;
      live = false;
      el.current = null;
      setFailed(true);
    };
    const tag = `re-ext-${slug}`;
    const timer = setTimeout(fail, LOAD_MS);
    void (async () => {
      await loader.import(`${API_BASE}/ext/${slug}/ui/${trim(entry)}`);
      await customElements.whenDefined(tag);
      if (!live) return;
      const e = document.createElement(tag) as ExtElement;
      // A constructor that throws leaves a plain element behind.
      if (!(e instanceof customElements.get(tag)!)) throw new Error(`${tag} did not construct`);
      pane.current!.replaceChildren(e);
      el.current = e;
      e.host = host.current!;
    })().then(() => clearTimeout(timer), fail);
    return () => {
      live = false;
      clearTimeout(timer);
      el.current = null;
    };
  }, [slug, entry]);
  return failed ? (
    <p className="err" role="alert">
      This extension is not answering
    </p>
  ) : (
    <div className="stack" ref={pane} />
  );
}

export default function ExtensionPage() {
  const { api } = useAdmin();
  const { slug = "", "*": path = "" } = useParams();
  const { data: list } = useSuspenseQuery(extensionsQuery(api));
  const e = list.find((x) => x.slug === slug);
  if (!e) return <Navigate replace to="/extensions" />;
  if (!e.entry)
    return (
      <div className="stack">
        <Sub>{`${e.name} has no page in the admin.`}</Sub>
      </div>
    );
  return <Mounted key={`${slug}/${e.entry}`} slug={slug} entry={e.entry} path={path} />;
}
