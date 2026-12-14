// Artwork loads only from the server's own origin.
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Art, Avatar } from "./art";

const ID = "01890000-0000-7000-8000-000000000001";
const OFF_ORIGIN = [
  "https://evil.com/x.jpg",
  "//evil.com/x.jpg",
  "@evil.com/x.jpg",
  "/\\evil.com/x.jpg",
  "api/v2/artwork/a.jpg",
];

const imgOf = (c: HTMLElement) => c.querySelector("img");

describe("Art", () => {
  it("loads a server path from the page's origin", () => {
    const { container } = render(<Art id={ID} src="/api/v2/artwork/w500/a.jpg" cls="p" />);
    expect(imgOf(container)?.getAttribute("src")).toBe(
      `${location.origin}/api/v2/artwork/w500/a.jpg`,
    );
  });

  it.each(OFF_ORIGIN)("shows the placeholder alone for %s", (src) => {
    const { container } = render(<Art id={ID} src={src} kind="movie" cls="p" />);
    expect(imgOf(container)).toBeNull();
    expect(container.querySelector(".artph")).not.toBeNull();
  });
});

describe("Avatar", () => {
  it("loads a server path from the page's origin", () => {
    const { container } = render(
      <Avatar p={{ id: ID, name: "Ann", avatarUrl: `/api/v2/profiles/${ID}/avatar` }} size={36} />,
    );
    expect(imgOf(container)?.getAttribute("src")).toBe(
      `${location.origin}/api/v2/profiles/${ID}/avatar`,
    );
  });

  it.each(OFF_ORIGIN)("shows the initial alone for %s", (avatarUrl) => {
    const { container } = render(<Avatar p={{ id: ID, name: "Ann", avatarUrl }} size={36} />);
    expect(imgOf(container)).toBeNull();
    expect(container.textContent).toBe("A");
  });
});
