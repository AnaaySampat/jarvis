/* DayLine.jsx — things in the order they happen, with more room where more time passes. */

/** From one to the next, as space: an hour is a little, half a day no more than a line. */
const gap = (row, next) =>
  next ? Math.min(26, Math.max(0, Math.round((next.at - row.at) / 60_000 / 9))) : 0;

/** `rows`: [{key, at, time, title, sub, past, now, bad, needs, onClick}]. */
export default function DayLine({ rows }) {
  return (
    <ol className="pg-day">
      {rows.map((r, i) => {
        const Line = r.onClick ? "button" : "div";
        const cls = [
          r.now ? "is-now" : r.past && "is-past",
          r.bad && "is-bad",
          r.needs && "is-needs-you",
        ];
        return (
          <li key={r.key} className={cls.filter(Boolean).join(" ") || undefined}>
            <Line
              className="pg-row"
              style={{ "--gap": `${gap(r, rows[i + 1])}px` }}
              {...(r.onClick ? { type: "button", onClick: r.onClick } : {})}
            >
              <time>{r.time}</time>
              <i aria-hidden="true" />
              <span className="pg-row__text">
                <span>{r.title}</span>
                {r.sub && (
                  <small className={r.bad ? "is-bad" : r.needs ? "is-needs" : undefined}>
                    {r.sub}
                  </small>
                )}
              </span>
            </Line>
          </li>
        );
      })}
    </ol>
  );
}
