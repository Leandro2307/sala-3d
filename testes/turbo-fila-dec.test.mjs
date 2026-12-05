// A fila do decodificador do turbo só é jogada fora quando levaria mais de ~300 ms para esvaziar (turbo.js
// limiteFilaDec). Relatórios de 2026-12-01: celulares que decodificavam em 10–14 ms perdiam a imagem
// (espera do quadro-chave) a cada rajada de 9 quadros depois de uma parada do Wi-Fi: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limiteFilaDec } from '../public/js/turbo.js';

test('decodificador rápido aguenta a rajada inteira', () => {
  assert.equal(limiteFilaDec(4), 75);
  assert.equal(limiteFilaDec(10), 36);
});

test('iPhone a 6 ms não joga fora a rajada de 37 quadros (João vitor, 2026-12-05)', () => {
  assert.ok(limiteFilaDec(6) >= 37);
  assert.ok(limiteFilaDec(6) * 6 <= 300, 'esvazia em até ~300 ms');
  assert.equal(limiteFilaDec(1), 75); // teto
});

test('celular de 10–14 ms não joga fora a rajada de 9 quadros do Wi-Fi', () => {
  for (const ms of [11, 12.8, 13.9, 14.6]) assert.ok(limiteFilaDec(ms) > 9, `${ms} ms`);
});

test('decodificador lento continua jogando fora cedo (nunca menos que 8)', () => {
  assert.equal(limiteFilaDec(40), 8);
  assert.equal(limiteFilaDec(137), 8);
  assert.ok(limiteFilaDec(25) <= 12);
});

test('sem medida ainda: um meio-termo', () => {
  assert.equal(limiteFilaDec(null), 15);
  assert.equal(limiteFilaDec(undefined), 15);
});
