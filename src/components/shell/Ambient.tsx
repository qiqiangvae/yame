export function Ambient() {
  return (
    <div className="ambient" aria-hidden="true">
      <span className="blob b1" />
      <span className="blob b2" />
      <span className="blob b3" />
      <span className="blob b4" />
      {/* Accent-reactive wash and depth layers; base layers live in base.css. */}
      <span className="aurora-sweep" />
      <span className="aurora-sheen" />
      <span className="aurora-vignette" />
      <div className="grain" />
    </div>
  );
}