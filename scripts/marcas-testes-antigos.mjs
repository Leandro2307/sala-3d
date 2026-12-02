// Marca de celular (cel:) para quem testou antes dela existir (2026-12-01): o arthurfernando testou às 19:44 só com a
// conta e o IP guardados e, às 22:20, testou de novo do mesmo Samsung A15 com outra conta e outro IP da mesma faixa.
// Refaz o resumo do celular a partir do relatório da pessoa (ambiente: gpu, tela, núcleos, memória) e grava a chave
// "sala|cel:<resumo>@<faixa do IP>" em sala3d_testes, como o servidor faria (server.js marcasDe).
// Rodar com o servidor parado ou logo antes de um deploy: o servidor lê sala3d_testes ao ligar.
//   node scripts/marcas-testes-antigos.mjs          (mostra o que gravaria)
//   node scripts/marcas-testes-antigos.mjs --gravar
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { resumoDoCelular } from '../public/js/marca-aparelho.js';

const require = createRequire(import.meta.url);
process.loadEnvFile(new URL('../.env', import.meta.url));
const mysql = require('mysql2/promise');
const gravar = process.argv.includes('--gravar');

// o mesmo de server.js faixaDoIp
function faixaDoIp(ip) {
  const v4 = String(ip || '').replace(/^::ffff:/i, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4.split('.').slice(0, 3).join('.');
  const g = String(ip || '').toLowerCase().split(':');
  return g.length >= 4 && g.slice(0, 3).every((x) => /^[0-9a-f]{1,4}$/.test(x)) ? g.slice(0, 3).join(':') : null;
}
const ehCelular = (ua) => /Android|iPhone|iPad|iPod|Mobile/i.test(ua || '');

const p = mysql.createPool({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASS, database: process.env.DB_NAME });
const [testes] = await p.query('SELECT chave, conta, fim FROM sala3d_testes');
const existe = new Set(testes.map((t) => t.chave));
const [rels] = await p.query('SELECT nome, sala, dados FROM sala3d_relatorios');
const resumosDe = new Map(); // "sala|conta" -> Set(resumo)
for (const r of rels) {
  let j;
  try {
    let s;
    try { s = zlib.gunzipSync(r.dados).toString(); } catch { s = r.dados.toString(); }
    j = JSON.parse(s);
  } catch { continue; }
  const a = j.ambiente;
  if (!a || !ehCelular(a.navegador)) continue;
  const m = String(a.tela || '').match(/^(\d+)x(\d+) @([\d.]+)$/);
  if (!m) continue;
  const conta = String(r.nome || '').replace(/\s*\((jogar|tv|sala)\)$/i, '').trim().toLowerCase();
  const k = `${r.sala}|${conta}`;
  if (!resumosDe.has(k)) resumosDe.set(k, new Set());
  resumosDe.get(k).add(resumoDoCelular({ gpu: a.gpu, largura: +m[1], altura: +m[2], dpr: +m[3], nucleos: a.nucleos, memoria: a.memoriaGb }));
}
let novas = 0;
for (const t of testes) {
  const ip = t.chave.match(/^(.+)\|ip:(.+)$/);
  if (!ip) continue;
  const [, sala, end] = ip;
  const faixa = faixaDoIp(end);
  const resumos = resumosDe.get(`${sala}|${t.conta}`);
  if (!faixa || !resumos) continue;
  for (const cel of resumos) {
    const chave = `${sala}|cel:${cel}@${faixa}`;
    if (existe.has(chave)) continue;
    existe.add(chave);
    novas++;
    console.log(`${gravar ? 'gravando' : 'gravaria'} ${chave} (${t.conta})`);
    if (gravar) await p.query('INSERT INTO sala3d_testes (chave, conta, fim) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE chave = chave', [chave, t.conta, t.fim]);
  }
}
console.log(`${novas} marca(s) de celular ${gravar ? 'gravadas' : 'a gravar (rode com --gravar)'}`);
await p.end();
