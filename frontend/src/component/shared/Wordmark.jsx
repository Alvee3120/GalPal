// The site logo: the store name as text, set in the heading font (Honacu) in the brand color.
// Text rather than an image so it stays crisp at any size and needs no asset.
// `monogram` renders the single "G" for square slots (image placeholders, decorative marks).
export default function Wordmark({ className = "", monogram = false }) {
  return (
    <span
      className={`custom-font ${monogram ? "" : "whitespace-nowrap"} ${className}`}
      style={{ color: "var(--color-brand)" }}
    >
      {monogram ? "G" : "GAL PAL"}
    </span>
  );
}
