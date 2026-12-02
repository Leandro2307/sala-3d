// O turbo do /jogar pode começar já no decodificador do processador (turbo.js processadorDeCara): num Android
// em que a placa segurava quadros e o processador deu conta (relatórios de 2026-12-01). Se o processador
// recusar antes do 1º quadro, volta à placa (largarProcDeCara): npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TurboRecebe } from '../public/js/turbo.js';

const largar = (s) => {
  const eventos = [];
  const ok = TurboRecebe.prototype.largarProcDeCara.call({ onEvento: (t) => eventos.push(t) }, s, new Error('Unsupported configuration'));
  return { ok, eventos };
};

test('começou no processador e ele recusou antes do 1º quadro: volta à placa', () => {
  let fechou = false;
  const s = { procDeCara: true, ajusteDec: 2, saiuDoDec: 0, dec: { state: 'configured', close: () => { fechou = true; } } };
  const { ok, eventos } = largar(s);
  assert.equal(ok, true);
  assert.equal(s.ajusteDec, 0);
  assert.equal(s.procDeCara, false);
  assert.equal(s.dec, null);
  assert.ok(fechou);
  assert.equal(eventos.length, 1);
});

test('já soltou quadros, ou foi para o processador porque a placa segurou: nada muda', () => {
  assert.equal(largar({ procDeCara: true, ajusteDec: 2, saiuDoDec: 3, dec: null }).ok, false);
  assert.equal(largar({ procDeCara: false, ajusteDec: 2, saiuDoDec: 0, dec: null }).ok, false);
  assert.equal(largar({ procDeCara: true, ajusteDec: 0, saiuDoDec: 0, dec: null }).ok, false);
});
