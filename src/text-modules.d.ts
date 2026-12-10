// Markdown files imported `with { type: "text" }` (the built-in prompt files) are their text.
declare module "*.md" {
  const text: string;
  export default text;
}
