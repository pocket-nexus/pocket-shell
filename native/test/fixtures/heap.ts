// What a client of a service does all day: rows it holds, and answers that
// arrive as text, are parsed and take the place of some of the rows.
type Row = { id: string; title: string; at: number; tags: string[]; text: string };
const make = (i: number, n: number): Row => ({ id: `row-${i}`, title: `Title of row number ${i}`, at: i * 1000 + n, tags: [`a${i % 7}`, `b${n % 5}`], text: "some words of a transcript ".repeat(4 + (i % 9)) });
const rows: Row[] = [];
for (let i = 0; i < 6000; i++) rows.push(make(i, 0));
let bytes = 0;
for (let n = 1; n <= 100; n++) {
  const answer = JSON.stringify(Array.from({ length: 400 }, (_, i) => make((i * 7 + n) % rows.length, n)));
  for (const row of JSON.parse(answer) as Row[]) rows[Number(row.id.slice(4))] = row;
  bytes += answer.length;
}
console.log(`${rows.length} ${bytes}`);
