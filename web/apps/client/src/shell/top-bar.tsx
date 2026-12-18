import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { SEARCH_DEBOUNCE_MS } from "@rabbit-ears/core/copy";
import { Avatar, Brand, Icon, Menu, MenuItem } from "@rabbit-ears/web-ui";
import { useSections } from "../hooks/use-sections";
import { sectionOf } from "../routes";
import { SECTION_KINDS, SECTIONS, sectionPath } from "../sections";
import { useSession } from "../session";

/** The bar over every page but the player and the forms. slot receives the page's InBar controls. */
export function TopBar({ slot }: { slot: (el: HTMLElement | null) => void }) {
  const session = useSession();
  const shown = useSections();
  const { pathname } = useLocation();
  const key = pathname.split("/")[1] || "home";
  const here = (s: string) => key === s || sectionOf(key) === s;
  const sections = SECTIONS.filter(([s]) => !SECTION_KINDS.includes(s) || shown.has(s));
  return (
    <header className="top">
      <Brand name={session.health.serverName ?? "Rabbit Ears"} />
      <nav aria-label="Library">
        {sections.map(([s, label]) => (
          <Link
            key={s}
            className="nav"
            to={sectionPath(s)}
            aria-current={here(s) ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      {/* Stands in for the navigation when the bar is too narrow for it. */}
      <Menu
        label="Sections"
        className="secw"
        trigger={(p) => (
          <button className="nav" type="button" {...p}>
            {sections.find(([s]) => here(s))?.[1] ?? "Sections"}
            <Icon name="down" size={16} />
          </button>
        )}
      >
        {sections.map(([s, label]) => (
          <MenuItem key={s} to={sectionPath(s)}>
            {label}
          </MenuItem>
        ))}
      </Menu>
      <span className="grow" />
      <span className="acts" ref={slot} />
      <SearchForm />
      <ProfileMenu />
    </header>
  );
}

function SearchForm() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const q = pathname === "/search" ? (params.get("q") ?? "") : "";
  const [value, setValue] = useState(q);
  const field = useRef<HTMLInputElement>(null);
  const typing = useRef<ReturnType<typeof setTimeout>>(undefined);
  // The field shows what the page searched for, unless it is being typed in.
  useEffect(() => {
    if (document.activeElement !== field.current) setValue(q);
  }, [q]);
  // Search, reached by a shortcut or a link, starts with the field.
  useEffect(() => {
    if (pathname === "/search") field.current?.focus();
  }, [pathname]);
  useEffect(() => () => clearTimeout(typing.current), []);
  const go = (text: string, replace: boolean) =>
    navigate(`/search?q=${encodeURIComponent(text)}`, { replace });
  const find = (text: string) => {
    const t = text.trim();
    // Searches typed on replace one another in history.
    if (t) go(t, pathname === "/search");
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    clearTimeout(typing.current);
    if (value.trim()) go(value.trim(), false);
  };
  return (
    <form className="search" role="search" onSubmit={submit}>
      <input
        ref={field}
        className="in"
        type="search"
        aria-label="Search"
        placeholder="Search"
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          clearTimeout(typing.current);
          typing.current = setTimeout(() => find(v), SEARCH_DEBOUNCE_MS);
        }}
      />
    </form>
  );
}

function ProfileMenu() {
  const s = useSession();
  return (
    <Menu
      label="Profile"
      trigger={(p) => (
        <button className="nav profile" type="button" {...p}>
          <Avatar p={s.profile} size={28} />
          <span>{s.profile.name}</span>
        </button>
      )}
    >
      <MenuItem onSelect={s.switchProfile}>Switch profile</MenuItem>
      <MenuItem to="/preferences">Preferences</MenuItem>
      {s.me.requests ? <MenuItem to="/discover">Discover</MenuItem> : null}
      {s.profile.kind === "adult" && s.me.account.isAdmin ? (
        <MenuItem to="/admin/" reload>
          Admin
        </MenuItem>
      ) : null}
      <MenuItem onSelect={s.signOut}>Sign out</MenuItem>
    </Menu>
  );
}
