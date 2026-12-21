// Cálculo de resultados: porcentajes que suman exactamente 100,0 % y ranking.
//
// Porcentajes: método del resto mayor sobre décimas de punto, calculado SOLO
// con votos válidos. Los participantes EMPATADOS reciben siempre el mismo
// porcentaje: el resto se reparte por grupos de empate; si a un grupo no le
// alcanzan las décimas restantes, no recibe ninguna (en ese caso la suma puede
// quedar en 99,9 % y la interfaz lo aclara). Sin empates, la suma es 100,0 %.
// Ranking: "competición" (1, 1, 3). Orden de empate: el de la lista de
// participantes (mismo criterio estable que el contador original).

export function computeResults(names, votesByName) {
  const rows = names.map((name, order) => ({ name, order, votes: votesByName.get(name) || 0, tenths: 0 }));
  const total = rows.reduce((sum, row) => sum + row.votes, 0);
  if (total > 0) {
    const scale = 1000; // décimas de porcentaje
    const groups = new Map();
    for (const row of rows) {
      const exact = (row.votes * scale) / total;
      row.tenths = Math.floor(exact);
      if (!groups.has(row.votes)) groups.set(row.votes, { votes: row.votes, remainder: exact - row.tenths, rows: [] });
      groups.get(row.votes).rows.push(row);
    }
    let missing = scale - rows.reduce((sum, row) => sum + row.tenths, 0);
    const ordered = [...groups.values()].filter((g) => g.votes > 0).sort((a, b) => b.remainder - a.remainder || b.votes - a.votes);
    for (const group of ordered) {
      if (missing <= 0) break;
      if (group.rows.length > missing) continue;
      for (const row of group.rows) row.tenths += 1;
      missing -= group.rows.length;
    }
  }
  const ranked = [...rows].sort((a, b) => b.votes - a.votes || a.order - b.order);
  let previousVotes = null;
  let previousRank = 0;
  ranked.forEach((row, index) => {
    row.rank = row.votes === previousVotes ? previousRank : index + 1;
    previousVotes = row.votes;
    previousRank = row.rank;
  });
  return ranked.map(({ name, order, votes, tenths, rank }) => ({
    name,
    order,
    votes,
    pct: total > 0 ? tenths / 10 : 0,
    rank,
    tied: ranked.filter((r) => r.votes === votes).length > 1,
  }));
}

export function formatPct(value) {
  return `${value.toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
}

/** Suma de porcentajes mostrados (en décimas), para avisar si el redondeo no da 100,0 %. */
export function pctSumTenths(results) {
  return results.reduce((sum, row) => sum + Math.round(row.pct * 10), 0);
}
