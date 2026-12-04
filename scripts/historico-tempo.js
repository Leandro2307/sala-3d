// O histórico do tempo de cada conta na lan house (aba Jogadores, sala3d_tempo), refeito do que já estava no banco
// (pedido de 2026-12-04: "já adicione os antigos, quem realmente alugou"). Antes do server.js contarTempoLan não havia
// essa conta; aqui ela sai de:
//   com a vez — as horas das reservas que valeram (paga, ou que acabou no fim marcado: a cortesia vira "cancelada"
//                quando acaba), juntas sem repetir (o defeito do tempo em dobro de 2026-12-03 gravou horas iguais duas
//                vezes); checkout abandonado e o que o dono desfez não contam. O liberado "até alguém novo" não guarda
//                o fim: conta o que a pessoa jogou nas 12 h seguintes.
//   jogou      — os relatórios de quem joga (jogo-diag.js, uma amostra a cada 2 s com a imagem) que caem dentro da vez.
// Só entra quem teve vez (alugou ou ganhou tempo). O nome do relatório ("Rodrigo13111 (jogar)") vira a conta. As reservas
// no banco começam em 2026-11-26 23:53: antes disso só há relatórios (testes do dono e de amigos), que não entram.
//
//   node scripts/historico-tempo.js            → mostra o ranking, não grava
//   node scripts/historico-tempo.js --gravar   → grava em sala3d_tempo (troca as linhas dos dias até agora)
//   --ate=<ms>  conta só até esse momento (ao subir o servidor novo, que passa a contar sozinho)
const fs = require('fs');
const path = require('path');

const HORA = 3600_000;
const SALA = 'principal';
const ATE_NOVO_MAX = 12 * HORA;
// Antes das partes (jogo-diag.js virarParte, 2026-11-26) o relatório guardava só as últimas 900 amostras (30 min):
// com 900 cravadas, a sessão foi mais longa que o relatório e conta inteira como jogada
const TETO_ANTIGO = 900;
// Vezes que o banco perdeu (as horas da noite de 2026-11-26 não ficaram nas reservas) e que se sabe por outro lado:
// o relatório e as anotações do teste (pedido de 2026-12-04: "o do davi, ele jogou 2 horas completas e sem sair")
const AJUSTES = [
  { conta: 'davizinks', maquina: 'ps5', de: '2026-11-26T20:53:00-03:00', ate: '2026-11-26T22:57:48-03:00' },
];
const diaBr = (ms) => new Date(ms - 3 * HORA).toISOString().slice(0, 10);
const meiaNoiteDepois = (ms) => Date.parse(`${diaBr(ms)}T03:00:00Z`) + 24 * HORA;

function lerEnv() {
  try {
    for (const linha of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
      const m = linha.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* sem .env */ }
}

// junta intervalos [a, b] que se encostam ou se cobrem
function juntar(lista) {
  const ord = lista.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of ord) {
    const u = out.at(-1);
    if (u && a <= u[1]) u[1] = Math.max(u[1], b);
    else out.push([a, b]);
  }
  return out;
}
// corta um intervalo nas meias-noites de Brasília: [[dia, segundos]]
function porDia(a, b) {
  const out = [];
  while (a < b) {
    const fim = Math.min(b, meiaNoiteDepois(a));
    out.push([diaBr(a), (fim - a) / 1000]);
    a = fim;
  }
  return out;
}
const sobrepoe = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));

async function main() {
  lerEnv();
  const gravar = process.argv.includes('--gravar');
  // O servidor conta sozinho desde o deploy de 2026-12-04 00:13 (c8c3bc8) e o histórico já foi gravado depois disso
  // (00:40): gravar de novo troca as linhas dos dias que cobre e apagaria o que o servidor contou. Só com --forcar.
  if (gravar && !process.argv.includes('--forcar')) {
    console.error('O histórico já está no banco e o servidor conta sozinho desde 2026-12-04 00:13. Gravar de novo apaga o que ele contou nos dias cobertos. Se for mesmo isso, use --gravar --forcar.');
    process.exit(1);
  }
  const ate = Number(process.argv.find((a) => a.startsWith('--ate='))?.slice(6)) || Date.now();
  const mysql = require('mysql2/promise');
  const c = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT) || 3306, user: process.env.DB_USER, password: process.env.DB_PASS, database: process.env.DB_NAME, charset: 'utf8mb4' });
  const q = async (sql, p) => (await c.query(sql, p))[0];

  const contas = new Set((await q('SELECT nome FROM sala3d_contas')).map((l) => l.nome));
  const semEspaco = new Map();
  for (const n of contas) {
    const k = n.replace(/\s+/g, '');
    semEspaco.set(k, semEspaco.has(k) ? null : n); // null: duas contas iguais sem o espaço, não dá para saber qual
  }
  const contaDoNome = (nome) => {
    const n = String(nome || '').toLowerCase().replace(/\s*\((jogar|tv)\)\s*$/, '').replace(/\s+/g, ' ').trim();
    if (contas.has(n)) return n;
    return semEspaco.get(n.replace(/\s+/g, '')) || null;
  };

  // ---- com a vez: as horas que valeram, por conta e máquina
  const reservas = await q('SELECT conta, maquina, sessao, status, inicio, fim_cedo, criada FROM sala3d_reservas WHERE sala = ?', [SALA]);
  const vez = new Map(); // `${conta}|${maquina}` → [[a, b]]
  const ateNovo = []; // { conta, maquina, inicio }
  for (const r of reservas) {
    const inicio = Number(r.inicio), fimCedo = r.fim_cedo ? Number(r.fim_cedo) : 0, criada = Number(r.criada);
    const m = r.maquina === 'ps5' ? 'ps5' : 'pc';
    if (r.sessao === 'ate-novo') {
      if (['usada', 'aberta'].includes(r.status) && inicio < ate) ateNovo.push({ conta: r.conta, maquina: m, inicio });
      continue;
    }
    if (r.status === 'usada' || r.status === 'aguardando' || r.status === 'pendente') continue; // o pedido de liberar, não a hora
    const a = r.sessao === 'cortesia' ? Math.max(inicio, criada) : inicio;
    let b;
    if (r.status === 'paga') b = fimCedo || inicio + HORA;
    else if (r.status === 'cancelada' && fimCedo) b = fimCedo; // acabou no fim marcado
    else continue; // checkout abandonado, encerrado ou desfeito: não dá para saber quanto valeu
    b = Math.min(b, ate);
    if (b <= a) continue;
    const k = `${r.conta}|${m}`;
    (vez.get(k) || vez.set(k, []).get(k)).push([a, b]);
  }

  // ---- os relatórios de quem joga: [a, b] e a fração com imagem (amostras a cada 2 s)
  const rel = await q("SELECT nome, resumo, UNIX_TIMESTAMP(criado_em) * 1000 AS a, UNIX_TIMESTAMP(mudou_em) * 1000 AS b FROM sala3d_relatorios WHERE lado = 'joga' AND sala = ?", [SALA]);
  const sessoes = new Map(); // conta → [{ a, b, fator }]
  let semConta = 0;
  for (const l of rel) {
    const conta = contaDoNome(l.nome);
    if (!conta) { semConta++; continue; }
    let amostras = 0;
    try { amostras = JSON.parse(l.resumo)?.amostras || 0; } catch { /* sem resumo */ }
    // o relatório vai a cada minuto: o 1º envio já leva o 1º minuto, então o começo é o envio menos o que já tinha
    const b = Math.min(Number(l.b), ate);
    const a = Math.min(Number(l.a) - 60_000, b);
    const dur = Math.max(1, b - a);
    const fator = amostras === TETO_ANTIGO ? 1 : Math.min(1, (amostras * 2000) / dur);
    (sessoes.get(conta) || sessoes.set(conta, []).get(conta)).push({ a, b, fator });
  }

  for (const x of AJUSTES) {
    const a = Date.parse(x.de), b = Math.min(Date.parse(x.ate), ate);
    const k = `${x.conta}|${x.maquina}`;
    if (b > a) (vez.get(k) || vez.set(k, []).get(k)).push([a, b]);
  }

  // o "até alguém novo": a vez é o que a pessoa jogou nas 12 h seguintes (até a próxima vez dela de outro tipo)
  for (const x of ateNovo) {
    const fim = x.inicio + ATE_NOVO_MAX;
    for (const s of sessoes.get(x.conta) || []) {
      const a = Math.max(s.a, x.inicio), b = Math.min(s.b, fim);
      if (b > a) {
        const k = `${x.conta}|${x.maquina}`;
        (vez.get(k) || vez.set(k, []).get(k)).push([a, b]);
      }
    }
  }

  // ---- soma por conta, dia e máquina
  const linhas = new Map(); // `${conta}|${dia}|${maquina}` → { conta, dia, maquina, vez, jogou, ultimo }
  const pegar = (conta, dia, m) => {
    const k = `${conta}|${dia}|${m}`;
    return linhas.get(k) || linhas.set(k, { conta, dia, maquina: m, vez: 0, jogou: 0, ultimo: 0 }).get(k);
  };
  for (const [k, lista] of vez) {
    const [conta, m] = k.split('|');
    for (const [a, b] of juntar(lista)) {
      for (const [dia, seg] of porDia(a, b)) pegar(conta, dia, m).vez += seg;
      // jogou: os pedaços dos relatórios dentro deste intervalo da vez
      for (const s of sessoes.get(conta) || []) {
        const ov = sobrepoe(a, b, s.a, s.b);
        if (!ov) continue;
        const ia = Math.max(a, s.a), ib = Math.min(b, s.b);
        for (const [dia, seg] of porDia(ia, ib)) {
          const t = pegar(conta, dia, m);
          t.jogou += seg * s.fator;
          t.ultimo = Math.max(t.ultimo, ib);
        }
      }
      const fim = pegar(conta, diaBr(b - 1), m);
      fim.ultimo = Math.max(fim.ultimo, b);
    }
  }
  const lista = [...linhas.values()].filter((t) => t.vez >= 60).map((t) => ({ ...t, vez: Math.round(t.vez), jogou: Math.round(Math.min(t.jogou, t.vez)) }));

  // ---- o ranking, para conferir
  const por = new Map();
  for (const t of lista) {
    const p = por.get(t.conta) || { conta: t.conta, vez: 0, jogou: 0, dias: new Set() };
    p.vez += t.vez; p.jogou += t.jogou; p.dias.add(t.dia);
    por.set(t.conta, p);
  }
  const h = (s) => { const m = Math.round(s / 60); return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`; };
  const rank = [...por.values()].sort((a, b) => b.jogou - a.jogou || b.vez - a.vez);
  console.log(`${rank.length} contas que tiveram vez · relatórios sem conta (dono, visitantes, quem só testou): ${semConta}`);
  console.log(`dias: ${lista.reduce((m, t) => (t.dia < m ? t.dia : m), '9999')} a ${lista.reduce((m, t) => (t.dia > m ? t.dia : m), '')}`);
  for (const [i, p] of rank.entries()) console.log(`${String(i + 1).padStart(3)}. ${p.conta.padEnd(22)} vez ${h(p.vez).padStart(6)}  jogou ${h(p.jogou).padStart(6)}  ${String(Math.round((p.jogou / p.vez) * 100)).padStart(3)}%  ${p.dias.size} dia(s)`);

  if (gravar) {
    await q(`CREATE TABLE IF NOT EXISTS sala3d_tempo (
      sala VARCHAR(40) NOT NULL, conta VARCHAR(20) NOT NULL, dia CHAR(10) NOT NULL, maquina VARCHAR(8) NOT NULL,
      vez_s INT NOT NULL DEFAULT 0, jogou_s INT NOT NULL DEFAULT 0, ultimo BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (sala, conta, dia, maquina), KEY (sala, dia)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await c.beginTransaction();
    // troca as linhas dos dias que este histórico cobre (rodar de novo dá o mesmo resultado)
    const dias = [...new Set(lista.map((t) => t.dia))];
    if (dias.length) await q('DELETE FROM sala3d_tempo WHERE sala = ? AND dia IN (?)', [SALA, dias]);
    // o MySQL compara sem acento ("artucunaré" = "artucunare"): duas contas assim somam na mesma linha
    if (lista.length) await q('INSERT INTO sala3d_tempo (sala, conta, dia, maquina, vez_s, jogou_s, ultimo) VALUES ? ON DUPLICATE KEY UPDATE vez_s = vez_s + VALUES(vez_s), jogou_s = jogou_s + VALUES(jogou_s), ultimo = GREATEST(ultimo, VALUES(ultimo))', [lista.map((t) => [SALA, t.conta, t.dia, t.maquina, t.vez, t.jogou, Math.round(t.ultimo)])]);
    await c.commit();
    console.log(`gravado: ${lista.length} linhas em sala3d_tempo`);
  }
  await c.end();
}

main().catch((err) => {
  console.error('Erro:', err.code || err.message);
  process.exit(1);
});
