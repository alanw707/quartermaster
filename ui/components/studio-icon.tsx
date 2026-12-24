const glyphs = {
  workflow: "M4 3h7v6H4z M13 15h7v6h-7z M7.5 9v7a2 2 0 0 0 2 2H13 M14 6h6m-3-3 3 3-3 3",
  goal: "M21 12a9 9 0 1 1-9-9 M17 12a5 5 0 1 1-5-5 M12 12l9-9 M16 8V4l4-3v3h3l-3 4z",
  workers: "M4 21v-2a5 5 0 0 1 10 0v2 M12.5 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M16 5a3 3 0 0 1 0 6 M17 14a5 5 0 0 1 4 5v2",
  progress: "M3 18V9m6 9V4m6 14v-7m6 7V6",
  attach: "M8 12l7-7a4 4 0 0 1 6 6l-9 9a6 6 0 0 1-9-9l9-9m5 6-9 9a2 2 0 0 1-3-3l9-9",
  drafts: "M6 3h8l5 5v13H6z M14 3v5h5 M9 13h7 M9 17h5",
  close: "M6 6l12 12M6 18 18 6",
  add: "M12 4v16M4 12h16",
  grip: "M8 5h.5M15 5h.5M8 12h.5M15 12h.5M8 19h.5M15 19h.5",
  up: "M5 15l7-7 7 7",
  down: "M5 9l7 7 7-7",
  back: "M19 12H5m6-6-6 6 6 6",
  run: "M6 4v16l13-8z",
};
export function Icon({ name }: { name: keyof typeof glyphs }) {
  return (
    <svg
      aria-hidden="true"
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={name === "grip" ? 3 : 1.8}
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d={glyphs[name]} />
    </svg>
  );
}
