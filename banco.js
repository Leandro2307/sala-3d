// Onde a sala guarda o que precisa sobreviver a um reinício do servidor: a configuração das salas
// das empresas (módulo, jogos, senha do dono) e as carteiras de moedas.
//
// Com DB_HOST, DB_USER, DB_PASS e DB_NAME no ambiente (no Render: Environment), usa o MySQL — as
// tabelas estão em banco/sala3d.sql. Sem isso, guarda em dados/*.json, que no Render grátis é
// apagado a cada reinício: serve para testar no PC.
const fs = require('fs');
const path = require('path');

const DADOS = path.join(__dirname, 'dados');

// arquivo JSON { chave: valor }, gravado com um pequeno atraso (várias mudanças = uma escrita)
function arquivo(nome) {
  const arq = path.join(DADOS, nome);
  let mapa = {};
  try {
    mapa = JSON.parse(fs.readFileSync(arq, 'utf8'));
  } catch { /* ainda não existe */ }
  let timer = null;
  return {
    mapa,
    salvar() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        fs.mkdir(DADOS, { recursive: true }, () => fs.writeFile(arq, JSON.stringify(mapa), () => {}));
      }, 1500);
    },
    // grava já o que estava esperando o atraso (servidor saindo)
    agora() {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      fs.mkdirSync(DADOS, { recursive: true });
      fs.writeFileSync(arq, JSON.stringify(mapa));
    },
  };
}

const TABELAS = [
  `CREATE TABLE IF NOT EXISTS sala3d_salas (
    nome        VARCHAR(40)  NOT NULL,
    config      MEDIUMTEXT   NOT NULL,
    senha_hash  VARCHAR(200) NULL,
    criada_em   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    mudou_em    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (nome)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS sala3d_moedas (
    nome      VARCHAR(40) NOT NULL,
    saldo     INT         NOT NULL DEFAULT 100,
    mudou_em  TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (nome)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // relatórios do modo jogo (jogo-diag.js), em JSON com gzip; ver guardarRelatorio
  `CREATE TABLE IF NOT EXISTS sala3d_relatorios (
    id        VARCHAR(40)  NOT NULL,
    lado      VARCHAR(12)  NOT NULL,
    sala      VARCHAR(40)  NULL,
    nome      VARCHAR(40)  NULL,
    inicio    VARCHAR(30)  NULL,
    resumo    TEXT         NULL,
    tamanho   INT          NOT NULL DEFAULT 0,
    dados     MEDIUMBLOB   NOT NULL,
    criado_em TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    mudou_em  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY (mudou_em)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house (lanhouse.js): a conta de cada jogador e os horários reservados
  `CREATE TABLE IF NOT EXISTS sala3d_contas (
    nome        VARCHAR(20)  NOT NULL,
    senha_hash  VARCHAR(200) NOT NULL,
    criada_em   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (nome)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  `CREATE TABLE IF NOT EXISTS sala3d_reservas (
    id        VARCHAR(32)  NOT NULL,
    sala      VARCHAR(40)  NOT NULL,
    conta     VARCHAR(20)  NOT NULL,
    maquina   VARCHAR(8)   NOT NULL DEFAULT 'pc',
    jogo      VARCHAR(120) NULL,
    jogo_nome VARCHAR(60)  NULL,
    dublagem  TINYINT      NULL,
    fim_cedo  BIGINT       NULL,
    pacote    VARCHAR(16)  NULL,
    inicio    BIGINT       NOT NULL,
    status    VARCHAR(12)  NOT NULL,
    sessao    VARCHAR(255) NULL,
    expira    BIGINT       NOT NULL DEFAULT 0,
    criada    BIGINT       NOT NULL,
    PRIMARY KEY (id),
    KEY (sala, inicio)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house: o teste grátis de 2 min já usado, por conta e por IP (lanhouse.js comecarTeste)
  `CREATE TABLE IF NOT EXISTS sala3d_testes (
    chave  VARCHAR(120) NOT NULL,
    conta  VARCHAR(20)  NOT NULL,
    fim    BIGINT       NOT NULL,
    PRIMARY KEY (chave)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house: o WhatsApp que quem testou e não alugou deixou para receber avisos de promoção (lan.html)
  `CREATE TABLE IF NOT EXISTS sala3d_whatsapp (
    conta   VARCHAR(20) NOT NULL,
    numero  VARCHAR(20) NOT NULL,
    criado  TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (conta)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house: o nome do Instagram de quem veio pelo link da campanha (?ig=… no link do botão da DM, origem-ig.js)
  `CREATE TABLE IF NOT EXISTS sala3d_instagram (
    conta   VARCHAR(20) NOT NULL,
    ig      VARCHAR(80) NOT NULL,
    criado  TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (conta)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house: o banco de horas (lanhouse.js). Cada linha é um movimento (compra, o dono pôs ou tirou, usou na agenda,
  // desmarcou); o saldo é a soma dos que valem (status 'ok'). A compra esperando o pagamento fica 'pendente'.
  `CREATE TABLE IF NOT EXISTS sala3d_horas (
    id      VARCHAR(32)  NOT NULL,
    sala    VARCHAR(40)  NOT NULL,
    conta   VARCHAR(20)  NOT NULL,
    delta   INT          NOT NULL,
    motivo  VARCHAR(20)  NOT NULL,
    status  VARCHAR(12)  NOT NULL,
    sessao  VARCHAR(255) NULL,
    criada  BIGINT       NOT NULL,
    PRIMARY KEY (id),
    KEY (sala, conta)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house: o funil do /jogar (pedido de 2026-12-03: leads do anúncio chegando e só 3 pagando). Cada aparelho conta
  // uma vez por etapa e por dia (abriu, entrou, imagem, teste, fim-teste, aluguel, pagamento, pagou).
  `CREATE TABLE IF NOT EXISTS sala3d_funil (
    dia     CHAR(10)    NOT NULL,
    marca   VARCHAR(40) NOT NULL,
    etapa   VARCHAR(16) NOT NULL,
    conta   VARCHAR(20) NULL,
    quando  BIGINT      NOT NULL,
    PRIMARY KEY (dia, marca, etapa),
    KEY (dia, etapa)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house: quanto tempo cada conta teve a vez e quanto jogou de verdade (pedido de 2026-12-03: "Rodrigo13111 6 h
  // total, 4:30 jogadas"), somado em segundos por dia e máquina (server.js contarTempoLan). vez_s: com a vez (pago,
  // liberado, banco, teste grátis); jogou_s: dentro disso, com a imagem chegando e a página aberta (lan-jogando).
  `CREATE TABLE IF NOT EXISTS sala3d_tempo (
    sala     VARCHAR(40) NOT NULL,
    conta    VARCHAR(20) NOT NULL,
    dia      CHAR(10)    NOT NULL,
    maquina  VARCHAR(8)  NOT NULL,
    vez_s    INT         NOT NULL DEFAULT 0,
    jogou_s  INT         NOT NULL DEFAULT 0,
    ultimo   BIGINT      NOT NULL DEFAULT 0,
    PRIMARY KEY (sala, conta, dia, maquina),
    KEY (sala, dia)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  // lan house: o que o dono recebeu por fora de cada conta (pedido de 2026-12-04: "deixe um local para eu colocar
  // quando eu já recebi"), em centavos; o caixa da lan house desconta do que a conta deve pelas horas liberadas
  `CREATE TABLE IF NOT EXISTS sala3d_recebido (
    id       VARCHAR(24)  NOT NULL,
    sala     VARCHAR(40)  NOT NULL,
    conta    VARCHAR(20)  NOT NULL,
    centavos INT          NOT NULL,
    nota     VARCHAR(80)  NULL,
    quando   BIGINT       NOT NULL,
    PRIMARY KEY (id),
    KEY (sala, conta)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

// relatórios guardados por no máximo tantos dias (e, sem MySQL, no máximo tantos arquivos)
const RELATORIOS_DIAS = 60;
const RELATORIOS_MAX = 300;

const salasArq = arquivo('salas.json');
const moedasArq = arquivo('moedas.json');
const contasArq = arquivo('contas.json');
const reservasArq = arquivo('reservas.json');
const testesArq = arquivo('testes.json');
const whatsArq = arquivo('whatsapp.json');
const igArq = arquivo('instagram.json');
const horasArq = arquivo('horas.json');
const funilArq = arquivo('funil.json');
const tempoArq = arquivo('tempo.json');
const recebidoArq = arquivo('recebido.json');
let pool = null;

async function iniciar() {
  const { DB_HOST, DB_USER, DB_PASS, DB_NAME } = process.env;
  if (!DB_HOST || !DB_USER || !DB_NAME) {
    console.log('  Dados:         arquivo dados/ (sem DB_HOST — no Render some a cada reinício)');
    return;
  }
  const mysql = require('mysql2/promise');
  pool = mysql.createPool({
    host: DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: DB_USER,
    password: DB_PASS,
    database: DB_NAME,
    charset: 'utf8mb4',
    connectionLimit: 4,
    connectTimeout: 10000,
    enableKeepAlive: true,
  });
  try {
    // cria as tabelas se ainda não existirem (o mesmo de banco/sala3d.sql): não precisa do phpMyAdmin
    for (const sql of TABELAS) await pool.query(sql);
    // tabela criada antes do logo da empresa: TEXT (64 kB) não cabe a config com o logo
    await pool.query('ALTER TABLE sala3d_salas MODIFY config MEDIUMTEXT NOT NULL').catch(() => {});
    // reservas de antes de separar PC e PS5: todas eram do PC
    await pool.query("ALTER TABLE sala3d_reservas ADD COLUMN maquina VARCHAR(8) NOT NULL DEFAULT 'pc' AFTER conta").catch(() => {});
    // o jogo escolhido ao alugar o PC (abre sozinho no horário)
    await pool.query('ALTER TABLE sala3d_reservas ADD COLUMN jogo VARCHAR(120) NULL AFTER maquina').catch(() => {});
    await pool.query('ALTER TABLE sala3d_reservas ADD COLUMN jogo_nome VARCHAR(60) NULL AFTER jogo').catch(() => {});
    // a dublagem escolhida ao alugar o PS5 (0: sem a voz da tradução; null: a de sempre, com ela)
    await pool.query('ALTER TABLE sala3d_reservas ADD COLUMN dublagem TINYINT NULL AFTER jogo_nome').catch(() => {});
    // "Jogar agora": a vez acaba no meio da hora (a última hora guarda o fim, em ms)
    await pool.query('ALTER TABLE sala3d_reservas ADD COLUMN fim_cedo BIGINT NULL AFTER dublagem').catch(() => {});
    // o pacote montado pelo dono (várias horas num pagamento só, com desconto): o id dele
    await pool.query('ALTER TABLE sala3d_reservas ADD COLUMN pacote VARCHAR(16) NULL AFTER fim_cedo').catch(() => {});
    // WhatsApp: um número em uma conta só (salvarWhatsapp). O que ficou repetido de antes fica na conta mais nova e o
    // banco passa a recusar o mesmo número em duas contas
    await pool.query(`DELETE w1 FROM sala3d_whatsapp w1 JOIN sala3d_whatsapp w2 ON w1.numero = w2.numero AND w1.conta <> w2.conta
      AND (w1.criado < w2.criado OR (w1.criado = w2.criado AND w1.conta < w2.conta))`).catch(() => {});
    await pool.query('ALTER TABLE sala3d_whatsapp ADD UNIQUE KEY numero (numero)').catch(() => {});
    await pool.query('SELECT 1 FROM sala3d_salas LIMIT 1');
    await pool.query('SELECT 1 FROM sala3d_moedas LIMIT 1');
    console.log(`  Dados:         MySQL em ${DB_HOST}`);
  } catch (err) {
    // sem conexão ou sem as tabelas: segue com arquivo, para a sala não cair por causa do banco
    console.warn(`  Dados:         não deu para usar o MySQL (${err.code || err.message}) — usando arquivo`);
    await pool.end().catch(() => {});
    pool = null;
  }
}

// { config, senhaHash } ou null se a sala nunca foi configurada
async function lerSala(nome) {
  if (!pool) {
    const s = salasArq.mapa[nome];
    return s ? { config: s.config || {}, senhaHash: s.senhaHash || null } : null;
  }
  const [linhas] = await pool.query('SELECT config, senha_hash FROM sala3d_salas WHERE nome = ?', [nome]);
  if (!linhas.length) return null;
  let config = {};
  try {
    config = JSON.parse(linhas[0].config);
  } catch { /* config estragada: volta ao padrão */ }
  return { config, senhaHash: linhas[0].senha_hash || null };
}

async function salvarSala(nome, config, senhaHash) {
  if (!pool) {
    salasArq.mapa[nome] = { config, senhaHash };
    salasArq.salvar();
    return;
  }
  await pool.query(
    'INSERT INTO sala3d_salas (nome, config, senha_hash) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE config = VALUES(config), senha_hash = VALUES(senha_hash)',
    [nome, JSON.stringify(config), senhaHash],
  );
}

async function lerSaldo(nome, inicial) {
  if (!pool) return moedasArq.mapa[nome] ?? inicial;
  const [linhas] = await pool.query('SELECT saldo FROM sala3d_moedas WHERE nome = ?', [nome]);
  return linhas.length ? linhas[0].saldo : inicial;
}

// Saldos mudam muito (cada aposta de dados): junta as mudanças e grava de 2 em 2 segundos.
const pendentes = new Map();
let timerSaldos = null;
function guardarSaldo(nome, saldo) {
  if (!pool) {
    moedasArq.mapa[nome] = saldo;
    moedasArq.salvar();
    return;
  }
  pendentes.set(nome, saldo);
  if (timerSaldos) return;
  timerSaldos = setTimeout(gravarSaldos, 2000);
}

async function gravarSaldos() {
  timerSaldos = null;
  if (!pendentes.size) return;
  const lote = [...pendentes];
  pendentes.clear();
  try {
    await pool.query('INSERT INTO sala3d_moedas (nome, saldo) VALUES ? ON DUPLICATE KEY UPDATE saldo = VALUES(saldo)', [lote]);
  } catch (err) {
    console.warn('[banco] moedas', err.code || err.message);
    // não perde: tenta de novo junto com a próxima mudança
    for (const [k, v] of lote) if (!pendentes.has(k)) pendentes.set(k, v);
  }
}

// ---------------------------------------------------------------- relatórios do modo jogo
// r: { id, lado, sala, nome, inicio, resumo (objeto), tamanho (bytes do JSON), dados (Buffer gzip) }.
// O mesmo id substitui (a página manda a sessão de novo a cada minuto).
const relatoriosArq = arquivo('relatorios.json'); // sem MySQL: o índice; o conteúdo em dados/relatorios/
const DIR_RELATORIOS = path.join(DADOS, 'relatorios');
let limpouRelatorios = 0;

async function guardarRelatorio(r) {
  const meta = { lado: r.lado, sala: r.sala, nome: r.nome, inicio: r.inicio, resumo: r.resumo, tamanho: r.tamanho };
  if (!pool) {
    await fs.promises.mkdir(DIR_RELATORIOS, { recursive: true });
    await fs.promises.writeFile(path.join(DIR_RELATORIOS, `${r.id}.json.gz`), r.dados);
    const m = relatoriosArq.mapa;
    m[r.id] = { ...meta, criado: m[r.id]?.criado || new Date().toISOString(), mudou: new Date().toISOString() };
    const ids = Object.keys(m).sort((a, b) => (m[a].mudou < m[b].mudou ? 1 : -1));
    for (const velho of ids.slice(RELATORIOS_MAX)) {
      delete m[velho];
      fs.promises.unlink(path.join(DIR_RELATORIOS, `${velho}.json.gz`)).catch(() => {});
    }
    relatoriosArq.salvar();
    return;
  }
  await pool.query(
    `INSERT INTO sala3d_relatorios (id, lado, sala, nome, inicio, resumo, tamanho, dados) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE lado = VALUES(lado), sala = VALUES(sala), nome = VALUES(nome), inicio = VALUES(inicio),
       resumo = VALUES(resumo), tamanho = VALUES(tamanho), dados = VALUES(dados)`,
    [r.id, r.lado, r.sala, r.nome, r.inicio, JSON.stringify(r.resumo ?? null), r.tamanho, r.dados],
  );
  if (Date.now() - limpouRelatorios > 6 * 3600_000) {
    limpouRelatorios = Date.now();
    pool.query('DELETE FROM sala3d_relatorios WHERE mudou_em < NOW() - INTERVAL ? DAY', [RELATORIOS_DIAS]).catch(() => {});
  }
}

// os relatórios de quem joga numa sala desde "desde" (ms), sem o conteúdo: { nome, amostras, a, b } (a = 1º envio,
// b = último). Para o histórico de reservas saber quem jogou de verdade dentro da vez (lanhouse.js historico).
async function lerSessoesJoga(sala, desde = 0) {
  const amostrasDe = (resumo) => {
    try { return (typeof resumo === 'string' ? JSON.parse(resumo) : resumo)?.amostras || 0; } catch { return 0; }
  };
  if (!pool) {
    return Object.values(relatoriosArq.mapa).filter((v) => v.lado === 'joga' && v.sala === sala && Date.parse(v.mudou) >= desde)
      .map((v) => ({ nome: v.nome, amostras: amostrasDe(v.resumo), a: Date.parse(v.criado), b: Date.parse(v.mudou) }));
  }
  const [linhas] = await pool.query(
    "SELECT nome, resumo, UNIX_TIMESTAMP(criado_em) * 1000 AS a, UNIX_TIMESTAMP(mudou_em) * 1000 AS b FROM sala3d_relatorios WHERE lado = 'joga' AND sala = ? AND mudou_em >= FROM_UNIXTIME(?)",
    [sala, Math.floor(desde / 1000)],
  );
  return linhas.map((l) => ({ nome: l.nome, amostras: amostrasDe(l.resumo), a: Number(l.a), b: Number(l.b) }));
}

// os mais recentes primeiro, sem o conteúdo
async function listarRelatorios(limite = 50) {
  if (!pool) {
    const m = relatoriosArq.mapa;
    return Object.entries(m).map(([id, v]) => ({ id, ...v }))
      .sort((a, b) => (a.mudou < b.mudou ? 1 : -1)).slice(0, limite);
  }
  const [linhas] = await pool.query(
    'SELECT id, lado, sala, nome, inicio, resumo, tamanho, criado_em, mudou_em FROM sala3d_relatorios ORDER BY mudou_em DESC LIMIT ?',
    [limite],
  );
  return linhas.map((l) => {
    let resumo = null;
    try { resumo = JSON.parse(l.resumo); } catch { /* sem resumo */ }
    return { id: l.id, lado: l.lado, sala: l.sala, nome: l.nome, inicio: l.inicio, resumo, tamanho: l.tamanho, criado: l.criado_em, mudou: l.mudou_em };
  });
}

// o Buffer gzip do relatório, ou null
async function lerRelatorio(id) {
  if (!pool) {
    if (!relatoriosArq.mapa[id]) return null;
    return fs.promises.readFile(path.join(DIR_RELATORIOS, `${id}.json.gz`)).catch(() => null);
  }
  const [linhas] = await pool.query('SELECT dados FROM sala3d_relatorios WHERE id = ?', [id]);
  return linhas[0]?.dados ?? null;
}

// ---------------------------------------------------------- lan house (ver lanhouse.js)
// { nome, senhaHash } ou null
async function lerConta(nome) {
  // senhaHash '' é a conta sem senha (entrou só com o nome para o teste grátis, ver lanhouse.js)
  if (!pool) return Object.hasOwn(contasArq.mapa, nome) ? { nome, senhaHash: contasArq.mapa[nome] } : null;
  const [linhas] = await pool.query('SELECT senha_hash FROM sala3d_contas WHERE nome = ?', [nome]);
  return linhas.length ? { nome, senhaHash: linhas[0].senha_hash } : null;
}

// até n contas que começam com "prefixo" (já em minúsculas), em ordem alfabética: o painel da lan house
// completa o nome enquanto o dono digita
async function buscarContas(prefixo, n = 10) {
  const p = String(prefixo || '');
  if (!p) return [];
  if (!pool) return Object.keys(contasArq.mapa).filter((x) => x.startsWith(p)).sort().slice(0, n);
  const esc = p.replace(/[\\%_]/g, (c) => '\\' + c); // o % e o _ do nome valem como letra
  const [linhas] = await pool.query('SELECT nome FROM sala3d_contas WHERE nome LIKE ? ORDER BY nome LIMIT ?', [`${esc}%`, n]);
  return linhas.map((l) => l.nome);
}

// false se o nome já existe
async function criarConta(nome, senhaHash) {
  if (!pool) {
    if (Object.hasOwn(contasArq.mapa, nome)) return false;
    contasArq.mapa[nome] = senhaHash;
    contasArq.salvar();
    return true;
  }
  const [r] = await pool.query('INSERT IGNORE INTO sala3d_contas (nome, senha_hash) VALUES (?, ?)', [nome, senhaHash]);
  return r.affectedRows === 1;
}

async function trocarSenhaConta(nome, senhaHash) {
  if (!pool) {
    contasArq.mapa[nome] = senhaHash;
    contasArq.salvar();
    return;
  }
  await pool.query('UPDATE sala3d_contas SET senha_hash = ? WHERE nome = ?', [senhaHash, nome]);
}

// as reservas que começam a partir de "desde" (ms)
async function lerReservas(desde) {
  if (!pool) return Object.values(reservasArq.mapa).filter((r) => r.inicio >= desde);
  const [linhas] = await pool.query('SELECT id, sala, conta, maquina, jogo, jogo_nome AS jogoNome, dublagem, fim_cedo AS fimCedo, pacote, inicio, status, sessao, expira, criada FROM sala3d_reservas WHERE inicio >= ?', [desde]);
  return linhas.map((l) => ({ ...l, inicio: Number(l.inicio), expira: Number(l.expira), criada: Number(l.criada), fimCedo: l.fimCedo == null ? undefined : Number(l.fimCedo), pacote: l.pacote || undefined }));
}

async function salvarReserva(r) {
  if (!pool) {
    reservasArq.mapa[r.id] = { ...r };
    // as de mais de 90 dias saem do arquivo
    for (const [id, v] of Object.entries(reservasArq.mapa)) if (v.inicio < Date.now() - 90 * 86400_000) delete reservasArq.mapa[id];
    reservasArq.salvar();
    return;
  }
  await pool.query(
    `INSERT INTO sala3d_reservas (id, sala, conta, maquina, jogo, jogo_nome, dublagem, fim_cedo, pacote, inicio, status, sessao, expira, criada) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), sessao = VALUES(sessao), expira = VALUES(expira), dublagem = VALUES(dublagem), fim_cedo = VALUES(fim_cedo)`,
    [r.id, r.sala, r.conta, r.maquina || 'pc', r.jogo || null, r.jogoNome || null, r.dublagem == null ? null : Number(r.dublagem) ? 1 : 0, r.fimCedo || null, r.pacote || null, r.inicio, r.status, r.sessao || null, r.expira || 0, r.criada],
  );
}

// o teste grátis da lan house: [{ chave, conta, fim }] ("sala|c:conta" ou "sala|ip:1.2.3.4")
async function lerTestes() {
  if (!pool) return Object.entries(testesArq.mapa).map(([chave, v]) => ({ chave, ...v }));
  const [linhas] = await pool.query('SELECT chave, conta, fim FROM sala3d_testes');
  return linhas.map((l) => ({ ...l, fim: Number(l.fim) }));
}

async function salvarTeste({ chave, conta, fim }) {
  if (!pool) {
    testesArq.mapa[chave] = { conta, fim };
    testesArq.salvar();
    return;
  }
  await pool.query('INSERT INTO sala3d_testes (chave, conta, fim) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE conta = VALUES(conta), fim = VALUES(fim)', [chave, conta, fim]);
}

// o dono deu outro teste grátis a uma conta (lanhouse.js novoTeste): as chaves dela somem
async function apagarTestes(chaves) {
  if (!chaves.length) return;
  if (!pool) {
    for (const c of chaves) delete testesArq.mapa[c];
    testesArq.salvar();
    return;
  }
  await pool.query('DELETE FROM sala3d_testes WHERE chave IN (?)', [chaves]);
}

// a conta já pagou algum aluguel pela Stripe (a 1ª hora mais barata do fim do teste é só para quem nunca pagou)
async function jaPagou(conta) {
  const pagou = (r) => r.conta === conta && String(r.sessao || '').startsWith('cs_') && ['paga', 'usada', 'devolver'].includes(r.status);
  if (!pool) return Object.values(reservasArq.mapa).some(pagou);
  const [linhas] = await pool.query("SELECT 1 FROM sala3d_reservas WHERE conta = ? AND sessao LIKE 'cs\\_%' AND status IN ('paga', 'usada', 'devolver') LIMIT 1", [conta]);
  return linhas.length > 0;
}

// WhatsApp para avisos de promoção: guardar (numero '' apaga) e a lista para o dono [{ conta, numero, criado }]
// Um número fica em uma conta só (pedido de 2026-12-04: a mesma pessoa criava outra conta com o mesmo WhatsApp e
// aparecia duas vezes na lista do dono): o número deixado agora sai da conta que tinha antes e fica nesta.
async function salvarWhatsapp(conta, numero) {
  if (!pool) {
    if (numero) {
      for (const [c, v] of Object.entries(whatsArq.mapa)) if (c !== conta && v.numero === numero) delete whatsArq.mapa[c];
      whatsArq.mapa[conta] = { numero, criado: Date.now() };
    } else delete whatsArq.mapa[conta];
    whatsArq.salvar();
    return;
  }
  if (!numero) {
    await pool.query('DELETE FROM sala3d_whatsapp WHERE conta = ?', [conta]);
    return;
  }
  await pool.query('DELETE FROM sala3d_whatsapp WHERE numero = ? AND conta <> ?', [numero, conta]);
  await pool.query('INSERT INTO sala3d_whatsapp (conta, numero) VALUES (?, ?) ON DUPLICATE KEY UPDATE numero = VALUES(numero)', [conta, numero]);
}
async function listarWhatsapp() {
  if (!pool) return Object.entries(whatsArq.mapa).map(([conta, v]) => ({ conta, numero: v.numero, criado: v.criado })).sort((a, b) => b.criado - a.criado);
  const [linhas] = await pool.query('SELECT conta, numero, UNIX_TIMESTAMP(criado) * 1000 AS criado FROM sala3d_whatsapp ORDER BY criado DESC LIMIT 500');
  return linhas.map((l) => ({ ...l, criado: Number(l.criado) }));
}

// Instagram da campanha: guardar o nome que veio no link para a conta, e ler o de várias contas ({ conta: ig })
async function salvarInstagram(conta, ig) {
  if (!pool) {
    igArq.mapa[conta] = { ig, criado: Date.now() };
    igArq.salvar();
    return;
  }
  await pool.query('INSERT INTO sala3d_instagram (conta, ig) VALUES (?, ?) ON DUPLICATE KEY UPDATE ig = VALUES(ig)', [conta, ig]);
}
async function lerInstagrams(contas) {
  const lista = [...new Set(contas)].filter(Boolean);
  if (!lista.length) return {};
  if (!pool) return Object.fromEntries(lista.filter((c) => igArq.mapa[c]).map((c) => [c, igArq.mapa[c].ig]));
  const [linhas] = await pool.query('SELECT conta, ig FROM sala3d_instagram WHERE conta IN (?)', [lista]);
  return Object.fromEntries(linhas.map((l) => [l.conta, l.ig]));
}

// Banco de horas da lan house: todos os movimentos [{ id, sala, conta, delta, motivo, status, sessao, criada }] e
// guardar um (o mesmo id substitui: a compra paga muda de 'pendente' para 'ok')
async function lerHoras() {
  if (!pool) return Object.values(horasArq.mapa).map((m) => ({ ...m }));
  const [linhas] = await pool.query('SELECT id, sala, conta, delta, motivo, status, sessao, criada FROM sala3d_horas');
  return linhas.map((l) => ({ ...l, delta: Number(l.delta), criada: Number(l.criada), sessao: l.sessao || null }));
}
async function salvarHoras(m) {
  const linha = { id: m.id, sala: m.sala, conta: m.conta, delta: m.delta, motivo: m.motivo, status: m.status, sessao: m.sessao || null, criada: m.criada };
  if (!pool) {
    horasArq.mapa[m.id] = linha;
    horasArq.salvar();
    return;
  }
  await pool.query(
    `INSERT INTO sala3d_horas (id, sala, conta, delta, motivo, status, sessao, criada) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE status = VALUES(status), sessao = VALUES(sessao)`,
    [linha.id, linha.sala, linha.conta, linha.delta, linha.motivo, linha.status, linha.sessao, linha.criada],
  );
}

// Funil do /jogar: marcar uma etapa (repetida no mesmo dia e aparelho não conta de novo; a conta que chegou depois
// fica guardada) e ler as linhas desde um dia [{ dia, marca, etapa, conta, quando }]
async function marcarFunil({ dia, marca, etapa, conta = null, quando = Date.now() }) {
  if (!pool) {
    const k = `${dia}|${marca}|${etapa}`;
    const v = funilArq.mapa[k];
    if (v && (v.conta || !conta)) return;
    funilArq.mapa[k] = { dia, marca, etapa, conta: conta || v?.conta || null, quando: v?.quando || quando };
    funilArq.salvar();
    return;
  }
  await pool.query(
    `INSERT INTO sala3d_funil (dia, marca, etapa, conta, quando) VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE conta = COALESCE(conta, VALUES(conta))`,
    [dia, marca, etapa, conta, quando],
  );
}
async function lerFunil(desdeDia) {
  if (!pool) return Object.values(funilArq.mapa).filter((l) => l.dia >= desdeDia).map((l) => ({ ...l }));
  const [linhas] = await pool.query('SELECT dia, marca, etapa, conta, quando FROM sala3d_funil WHERE dia >= ?', [desdeDia]);
  return linhas.map((l) => ({ ...l, quando: Number(l.quando) }));
}

// Tempo de cada conta na lan house: somar segundos ({ sala, conta, dia, maquina, vez, jogou, ultimo }) e ler as linhas
// de uma sala desde um dia [{ conta, dia, maquina, vez, jogou, ultimo }]
async function somarTempo(lista) {
  if (!lista.length) return;
  if (!pool) {
    for (const t of lista) {
      const k = `${t.sala}|${t.conta}|${t.dia}|${t.maquina}`;
      const v = tempoArq.mapa[k] || { sala: t.sala, conta: t.conta, dia: t.dia, maquina: t.maquina, vez: 0, jogou: 0, ultimo: 0 };
      v.vez += t.vez;
      v.jogou += t.jogou;
      v.ultimo = Math.max(v.ultimo, t.ultimo);
      tempoArq.mapa[k] = v;
    }
    tempoArq.salvar();
    return;
  }
  await pool.query(
    `INSERT INTO sala3d_tempo (sala, conta, dia, maquina, vez_s, jogou_s, ultimo) VALUES ?
     ON DUPLICATE KEY UPDATE vez_s = vez_s + VALUES(vez_s), jogou_s = jogou_s + VALUES(jogou_s), ultimo = GREATEST(ultimo, VALUES(ultimo))`,
    [lista.map((t) => [t.sala, t.conta, t.dia, t.maquina, Math.round(t.vez), Math.round(t.jogou), t.ultimo])],
  );
}
async function lerTempo(sala, desdeDia = '0000-00-00') {
  if (!pool) return Object.values(tempoArq.mapa).filter((l) => l.sala === sala && l.dia >= desdeDia).map(({ sala: _s, ...l }) => ({ ...l }));
  const [linhas] = await pool.query('SELECT conta, dia, maquina, vez_s, jogou_s, ultimo FROM sala3d_tempo WHERE sala = ? AND dia >= ?', [sala, desdeDia]);
  return linhas.map((l) => ({ conta: l.conta, dia: l.dia, maquina: l.maquina, vez: l.vez_s, jogou: l.jogou_s, ultimo: Number(l.ultimo) }));
}

// Caixa da lan house: o que o dono recebeu por fora [{ id, conta, centavos, nota, quando }]; guardar um, apagar um
async function lerRecebidos(sala) {
  if (!pool) return Object.values(recebidoArq.mapa).filter((l) => l.sala === sala).map(({ sala: _s, ...l }) => ({ ...l }));
  const [linhas] = await pool.query('SELECT id, conta, centavos, nota, quando FROM sala3d_recebido WHERE sala = ?', [sala]);
  return linhas.map((l) => ({ ...l, centavos: Number(l.centavos), quando: Number(l.quando), nota: l.nota || null }));
}
async function salvarRecebido(r) {
  if (!pool) {
    recebidoArq.mapa[r.id] = { ...r };
    recebidoArq.salvar();
    return;
  }
  await pool.query('INSERT INTO sala3d_recebido (id, sala, conta, centavos, nota, quando) VALUES (?, ?, ?, ?, ?, ?)',
    [r.id, r.sala, r.conta, r.centavos, r.nota || null, r.quando]);
}
async function apagarRecebido(sala, id) {
  if (!pool) {
    if (recebidoArq.mapa[id]?.sala === sala) delete recebidoArq.mapa[id];
    recebidoArq.salvar();
    return;
  }
  await pool.query('DELETE FROM sala3d_recebido WHERE sala = ? AND id = ?', [sala, id]);
}

// Servidor saindo (deploy, Ctrl+C): o que esperava o atraso vai para o banco antes do fim.
async function encerrar() {
  salasArq.agora();
  moedasArq.agora();
  relatoriosArq.agora();
  contasArq.agora();
  reservasArq.agora();
  testesArq.agora();
  whatsArq.agora();
  igArq.agora();
  horasArq.agora();
  funilArq.agora();
  tempoArq.agora();
  recebidoArq.agora();
  if (!pool) return;
  clearTimeout(timerSaldos);
  await gravarSaldos();
  await pool.end().catch(() => {});
}

module.exports = { iniciar, lerSessoesJoga, lerSala, salvarSala, lerSaldo, guardarSaldo, guardarRelatorio, listarRelatorios, lerRelatorio, lerConta, buscarContas, criarConta, trocarSenhaConta, lerReservas, salvarReserva, lerTestes, salvarTeste, apagarTestes, jaPagou, salvarWhatsapp, listarWhatsapp, salvarInstagram, lerInstagrams, lerHoras, salvarHoras, marcarFunil, lerFunil, somarTempo, lerTempo, lerRecebidos, salvarRecebido, apagarRecebido, encerrar };
