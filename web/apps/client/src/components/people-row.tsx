// A row of people, photo, name and what they did: a title's cast and crew.
import { Link } from "react-router";
import type { Schemas } from "@rabbit-ears/core";
import { mergeCrew } from "@rabbit-ears/core/format";
import { Art } from "@rabbit-ears/web-ui";

type Credit = Schemas["Credit"];

/** A colored circle, painted with the headshot when the provider has one, name and role below. */
export function Person({
  id,
  name,
  headshotUrl,
  role,
}: {
  id: string;
  name: string;
  headshotUrl?: string;
  role?: string;
}) {
  return (
    <Link className="person" to={`/person/${id}`}>
      <Art id={id} src={headshotUrl} kind="person" cls="face" />
      <b>{name}</b>
      {role ? <span className="sub">{role}</span> : null}
    </Link>
  );
}

function PeopleRow({
  label,
  people,
  role,
}: {
  label: string;
  people: Credit[];
  role: (c: Credit) => string | undefined;
}) {
  if (!people.length) return null;
  return (
    <section aria-label={label}>
      <h2 className="sec">{label}</h2>
      <div className="strip">
        {people.map((p) => (
          <Person
            key={p.personId}
            id={p.personId}
            name={p.name}
            headshotUrl={p.headshotUrl}
            role={role(p)}
          />
        ))}
      </div>
    </section>
  );
}

export const CastRow = ({ cast }: { cast: Credit[] }) => (
  <PeopleRow label="Cast" people={cast} role={(c) => c.character} />
);

/** Crew in server order, a person with several jobs once. */
export const CrewRow = ({ crew }: { crew: Credit[] }) => (
  <PeopleRow label="Crew" people={mergeCrew(crew)} role={(c) => c.job} />
);
