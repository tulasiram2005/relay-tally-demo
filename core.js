export function merge(...sets) {
  const map = new Map();
  for (const rows of sets) {
    if (!Array.isArray(rows)) throw Error("Expected a report list");
    for (const row of rows) {
      const { id, ref, site, role, actor, count, time } = row || {};
      if (
        !/^[a-f0-9-]{36}$/.test(id) ||
        typeof id !== "string" ||
        typeof ref !== "string" ||
        !/^[A-Z0-9-]{2,32}$/.test(ref) ||
        ![site, actor].every(
          (v) =>
            typeof v === "string" &&
            v === v.trim() &&
            v.length > 0 &&
            v.length <= 48 &&
            !/[\x00-\x1f]/.test(v),
        ) ||
        !["sent", "received", "recount"].includes(role) ||
        !Number.isInteger(count) ||
        count < 0 ||
        count > 99999 ||
        typeof time !== "string" ||
        !Number.isFinite(Date.parse(time)) ||
        new Date(time).toISOString() !== time
      )
        throw Error("Invalid report. Check reference, names, count and date.");
      const clean = { id, ref, site, role, actor, count, time };
      if (role === "recount") {
        if (
          !Array.isArray(row.covers) ||
          row.covers.length < 2 ||
          row.covers.length > 500 ||
          !row.covers.every(
            (x) => typeof x === "string" && /^[a-f0-9-]{36}$/.test(x),
          ) ||
          new Set(row.covers).size !== row.covers.length ||
          typeof row.note !== "string" ||
          !row.note.trim() ||
          row.note.length > 180
        )
          throw Error("Invalid recount evidence");
        clean.covers = [...row.covers].sort();
        clean.note = row.note.trim();
      }
      if (map.has(id) && JSON.stringify(map.get(id)) !== JSON.stringify(clean))
        throw Error("Conflicting report ID. Nothing merged.");
      map.set(id, clean);
    }
  }
  if (map.size > 500)
    throw Error(
      "Pilot limit of 500 reports reached. Export records and start a new workspace.",
    );
  return [...map.values()].sort(
    (a, b) => b.time.localeCompare(a.time) || a.id.localeCompare(b.id),
  );
}
export function cases(rows) {
  return [...Map.groupBy(merge(rows), (r) => r.ref)]
    .map(([ref, items]) => {
      const sent = items.filter((x) => x.role === "sent"),
        received = items.filter((x) => x.role === "received");
      const delta =
        sent.length === 1 && received.length === 1
          ? received[0].count - sent[0].count
          : null;
      const original = items.filter((x) => x.role !== "recount");
      const recounts = items.filter((x) => x.role === "recount");
      const closure = recounts.find(
        (x) =>
          x.covers.length === items.length - 1 &&
          items.every((y) => y === x || x.covers.includes(y.id)),
      );
      const status =
        closure && sent.length && received.length
          ? "Resolved"
          : recounts.length
            ? "Review"
            : sent.length > 1 ||
                received.length > 1 ||
                new Set(items.map((x) => x.site.toLowerCase())).size > 1 ||
                new Set(items.map((x) => x.actor.toLowerCase())).size <
                  items.length
              ? "Review"
              : delta === null
                ? "Waiting"
                : delta
                  ? "Mismatch"
                  : "Matched";
      return {
        ref,
        items,
        original,
        recounts,
        closure,
        sent,
        received,
        delta,
        status,
      };
    })
    .sort(
      (a, b) =>
        ["Mismatch", "Review", "Waiting", "Matched", "Resolved"].indexOf(
          a.status,
        ) -
        ["Mismatch", "Review", "Waiting", "Matched", "Resolved"].indexOf(
          b.status,
        ),
    );
}
