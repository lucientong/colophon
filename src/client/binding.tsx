// Decorative bindings use only the public title, never a private cover image.
export function Binding({ title, shade }: { title: string; shade?: number }) {
  const variant = Array.from(title).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  return (
    <span className="library-cover" data-cloth={shade ?? variant % 5} aria-hidden="true">
      <span data-long={Array.from(title).length > 8}>{title}</span>
      <svg
        aria-hidden="true"
        viewBox="0 0 160 134"
        fill="none"
        stroke="currentColor"
        strokeWidth="0.8"
      >
        <circle cx="56" cy="37" r="18" />
        <circle cx="56" cy="37" r="21" strokeDasharray="1 3" />
        {variant % 5 === 4 ? (
          <>
            <path d="M90 85 112 42 112 85ZM115 52 134 84 115 84ZM79 89H139L131 98H92ZM14 32Q20 31 23 36Q24 31 30 31M6 20Q12 19 15 24Q16 19 22 19" />
            <path d="M10 71H83 M0 77H69 M17 84H74M0 91H60M40 98H76M10 105H155M0 112H160M25 119H135M104 126H160" />
          </>
        ) : variant % 2 ? (
          [0, 4, 8, 12, 16, 20, 24, 28].map((y) => (
            <path
              key={y}
              transform={`translate(0 ${y})`}
              d="M0 59Q20 22 52 67T109 64T164 61M-2 88Q30 113 60 90T122 84T166 97"
            />
          ))
        ) : (
          <>
            <path d="M0 58 26 32 50 70 64 48 82 68 104 31 126 75 160 58M16 43l7 2 3-4 4 5 3-3M90 54l8-6 7 6 4-10 6 9" />
            {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map((y) => (
              <path key={y} transform={`translate(0 ${y})`} d="M-4 69Q26 93 90 74T164 72" />
            ))}
          </>
        )}
      </svg>
    </span>
  );
}
