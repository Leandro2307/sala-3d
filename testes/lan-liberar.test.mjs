// Tempo liberado pelo dono (lanhouse.js liberar e comecarLiberadas): começa uma vez só mesmo com várias chamadas
// juntas (join, login e a volta de 5 s do servidor) e não espera a hora de outra conta que só está pagando.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HORA = 3600_000;

async function montar(t, iniciais = []) {
  const real = { now: Date.now, log: console.log, warn: console.warn };
  const agora = Date.UTC(2026, 11, 3, 14, 20, 0); // 11:20 em Brasília
  Date.now = () => agora;
  console.log = () => {};
  console.warn = () => {};
  const guardadas = new Map(iniciais.map((r) => [r.id, { ...r }]));
  const espera = () => new Promise((ok) => setTimeout(ok, 5)); // o banco demora: abre a janela da corrida
  const banco = {
    lerReservas: async () => [...guardadas.values()].map((r) => ({ ...r })),
    salvarReserva: async (r) => { await espera(); guardadas.set(r.id, { ...r }); },
    lerTestes: async () => [],
    salvarTeste: async () => {},
    lerConta: async () => ({ senhaHash: 'x' }),
    criarConta: async () => true,
  };
  const lan = require('../lanhouse.js')({
    banco, hashSenha: (s) => s, confereSenha: (a, b) => a === b, podeTentar: () => true, bloqueado: () => false,
    configDaSala: async () => ({ lanhouse: { ligada: true, abre: 0, fecha: 24 } }), jogosDaSala: async () => [],
  });
  await lan.iniciar();
  t.after(() => Object.assign(console, { log: real.log, warn: real.warn }) && (Date.now = real.now));
  return { lan, agora, guardadas };
}

test('várias chamadas juntas começam o liberado uma vez só (3 h, não 6 h)', async (t) => {
  const { lan, agora } = await montar(t);
  const r = await lan.liberar({ sala: 'principal', conta: 'rodrigo13111', maquina: 'ps5', horas: 3 });
  assert.equal(r.ok, true);
  await Promise.all([1, 2, 3].map(() => lan.comecarLiberadas('principal', 'rodrigo13111')));
  const vez = lan.jogadorAgora('principal', 'ps5');
  assert.equal(vez.conta, 'rodrigo13111');
  assert.equal(vez.fim, agora + 3 * HORA);
});

test('a hora de outra conta só pagando não segura o liberado', async (t) => {
  const inicio = Math.floor(Date.UTC(2026, 11, 3, 14, 20, 0) / HORA) * HORA;
  const pagando = { id: 'samuel1', sala: 'principal', conta: 'samuel machado', maquina: 'ps5', inicio, status: 'pendente', sessao: 'cs_test_x', expira: Date.UTC(2026, 11, 3, 14, 40, 0), criada: inicio };
  const { lan, agora, guardadas } = await montar(t, [pagando]);
  await lan.liberar({ sala: 'principal', conta: 'rodrigo13111', maquina: 'ps5', horas: 3 });
  const comecou = await lan.comecarLiberadas('principal', 'rodrigo13111');
  assert.deepEqual(comecou, ['PS5']);
  assert.equal(lan.jogadorAgora('principal', 'ps5').fim, agora + 3 * HORA);
  assert.equal(guardadas.get('samuel1').status, 'cancelada');
});
