// What changed in the server, newest first, by the day it changed.
import { day } from "@rabbit-ears/core/changelog";
import { serverChangelog } from "@rabbit-ears/web-ui";
import { Card, Header } from "../components/common";
import { useAdmin } from "../session";

export default function WhatsNewPage() {
  const { health } = useAdmin();
  return (
    <div className="stack">
      <Header title="What's new" caption={`This server is ${health.version}`} />
      {serverChangelog.length ? (
        serverChangelog.map((e) => (
          <Card key={e.date} title={day(e.date)}>
            <ul className="changes">
              {e.changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </Card>
        ))
      ) : (
        <p className="sub">Nothing here yet.</p>
      )}
    </div>
  );
}
