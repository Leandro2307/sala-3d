// Turbo com a página escondida (outro app, tela travada): não desiste nem pela fila no fundo nem por
// "sem imagem" (relatório do Bruno, 2026-12-02 21:23). TurboRecebe.vigiar em turbo.js: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurboRecebe } from '../public/js/turbo.js';

// o bastante de um TurboRecebe e de uma sessão para rodar o vigia sem página de verdade
function montar() {
  const t = Object.create(TurboRecebe.prototype);
  t.desistencias = [];
  t.eventos = [];
  t.posicionar = () => {};
  t.vigiarSom = () => {};
  t.pedirChave = () => {};
  t.socorrer = () => false;
  t.falhou = (motivo, fundo) => t.desistencias.push({ motivo, fundo: !!fundo });
  t.onEvento = (texto) => t.eventos.push(texto);
  const s = {
    inicio: 0, desenhou: 0, vigiouEm: 0, paradaEm: 0, ritmo: {}, conta: { decMs: [] },
    filaLentaDesde: 0, fundoDesde: 0, janelaViagem: [], esperaChave: false, montando: false,
    canal: { readyState: 'open', send() {} }, pingEm: Infinity, filaEm: Infinity,
    tela: { height: 150 }, cfgAtual: null,
  };
  t.s = s;
  return { t, s };
}

// roda o vigia de `de` a `ate` ms, a cada `passo` ms (o Chrome escondido roda os timers a ~1 s)
function rodar(t, s, de, ate, passo) {
  const real = performance.now;
  try {
    for (let agora = de; agora <= ate && !t.desistencias.length; agora += passo) {
      performance.now = () => agora;
      t.vigiar(s);
    }
  } finally {
    performance.now = real;
  }
}

function comPagina(escondida, f) {
  const antes = globalThis.document;
  globalThis.document = { hidden: escondida };
  try { f(); } finally {
    if (antes === undefined) delete globalThis.document;
    else globalThis.document = antes;
  }
}

test('escondida: sem imagem nenhuma por 60 s, não desiste', () => {
  const { t, s } = montar();
  comPagina(true, () => rodar(t, s, 0, 60_000, 1000));
  assert.deepEqual(t.desistencias, []);
});

test('escondida: no menor tamanho com a fila alta por 60 s, não desiste', () => {
  const { t, s } = montar();
  s.desenhou = 1;
  s.fundoDesde = 1;
  comPagina(true, () => rodar(t, s, 0, 60_000, 1000));
  assert.deepEqual(t.desistencias, []);
  assert.equal(s.fundoDesde, 0);
});

test('escondida não gera o evento de página parada a cada segundo', () => {
  const { t, s } = montar();
  comPagina(true, () => rodar(t, s, 0, 30_000, 1300));
  assert.equal(t.eventos.filter((e) => e.includes('ficou parada')).length, 0);
});

test('voltou a aparecer e nada chega: "sem imagem" conta a partir da volta', () => {
  const { t, s } = montar();
  comPagina(true, () => rodar(t, s, 0, 60_000, 1000));
  comPagina(false, () => rodar(t, s, 60_250, 63_000, 250));
  assert.deepEqual(t.desistencias, []); // dentro da carência + SEM_IMAGEM
  comPagina(false, () => rodar(t, s, 63_250, 80_000, 250));
  assert.deepEqual(t.desistencias.map((d) => d.motivo), ['sem-imagem']);
});

test('visível, fila no fundo por mais de 8 s: continua desistindo como antes', () => {
  const { t, s } = montar();
  s.desenhou = 1;
  s.fundoDesde = 1;
  comPagina(false, () => rodar(t, s, 250, 20_000, 250));
  assert.deepEqual(t.desistencias, [{ motivo: 'lento', fundo: true }]);
});
