// Teste grátis um por aparelho (relato de 2026-12-01: luciacaminos e jasonduval eram a mesma pessoa, no mesmo PC e no
// mesmo Opera, com outro IP pela VPN do Opera). Além da conta e do IP, o teste marca o número guardado no navegador
// (ap:) e o resumo do PC (pc:); outra conta com qualquer uma dessas marcas já não testa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

async function montar(t, guardados = []) {
  const real = { log: console.log, warn: console.warn };
  console.log = () => {};
  console.warn = () => {};
  t.after(() => { console.log = real.log; console.warn = real.warn; });
  const salvos = new Map(guardados.map((g) => [g.chave, g]));
  const banco = {
    lerReservas: async () => [],
    salvarReserva: async () => {},
    lerTestes: async () => [...salvos.values()],
    salvarTeste: async (g) => { salvos.set(g.chave, g); },
    apagarTestes: async (chaves) => { for (const c of chaves) salvos.delete(c); },
    lerConta: async () => null,
  };
  const criar = require('../lanhouse.js');
  const novo = async () => {
    const lan = criar({
      banco, hashSenha: (s) => s, confereSenha: () => true, podeTentar: () => true, bloqueado: () => false,
      configDaSala: async () => ({ lanhouse: { ligada: true, abre: 8, fecha: 24 } }),
      jogosDaSala: async () => [], filaBloqueia: () => null,
    });
    await lan.iniciar();
    return lan;
  };
  return { lan: await novo(), novo, salvos };
}

const LUCIA = ['ip:45.250.252.51', 'ap:k3j2h4g5f6d7s8a9', 'pc:1x2y3z4w5v'];

test('outra conta no mesmo navegador, com outro IP, não pega outro teste', async (t) => {
  const { lan } = await montar(t);
  assert.ok(lan.comecarTeste('principal', 'luciacaminos', LUCIA, 300_000));
  const jason = ['ip:144.48.38.146', 'ap:k3j2h4g5f6d7s8a9', 'pc:1x2y3z4w5v'];
  assert.deepEqual(lan.teste('principal', 'jasonduval', jason), { acabou: true, outra: 'ap', ip: false });
  assert.equal(lan.comecarTeste('principal', 'jasonduval', jason, 300_000), null);
});

test('aba anônima ou outro navegador do mesmo PC: o resumo do PC barra', async (t) => {
  const { lan } = await montar(t);
  lan.comecarTeste('principal', 'luciacaminos', LUCIA, 300_000);
  const anonima = ['ip:144.48.38.146', 'ap:zzzzzzzzzzzzzzzz', 'pc:1x2y3z4w5v'];
  assert.equal(lan.teste('principal', 'jasonduval', anonima).outra, 'pc');
});

test('o mesmo IP continua barrando, e aparelho e IP novos testam', async (t) => {
  const { lan } = await montar(t);
  lan.comecarTeste('principal', 'luciacaminos', LUCIA, 300_000);
  assert.equal(lan.teste('principal', 'outro', ['ip:45.250.252.51']).acabou, true);
  assert.equal(lan.teste('principal', 'outro', '45.250.252.51').acabou, true); // o IP em texto (jeito antigo)
  assert.deepEqual(lan.teste('principal', 'outro', ['ip:1.1.1.1', 'ap:novo12345678', 'pc:novo123']), {});
  // outra sala não conta
  assert.deepEqual(lan.teste('outra', 'jasonduval', LUCIA), {});
  // a própria conta segue com o teste dela
  assert.ok(lan.teste('principal', 'luciacaminos', LUCIA).fim);
});

test('as marcas do aparelho ficam guardadas e o "outro teste" do dono apaga as da conta', async (t) => {
  const { lan, novo, salvos } = await montar(t);
  lan.comecarTeste('principal', 'luciacaminos', LUCIA, 300_000);
  assert.deepEqual([...salvos.keys()].sort(), ['principal|ap:k3j2h4g5f6d7s8a9', 'principal|c:luciacaminos', 'principal|ip:45.250.252.51', 'principal|pc:1x2y3z4w5v']);
  const depois = await novo(); // o servidor reiniciou
  assert.equal(depois.teste('principal', 'jasonduval', ['ap:k3j2h4g5f6d7s8a9']).acabou, true);
  assert.equal((await depois.novoTeste('principal', 'luciacaminos')).ok, true);
  assert.deepEqual(depois.teste('principal', 'jasonduval', LUCIA), {});
});

test('o mesmo celular em outro IP da mesma faixa (arthurfernando, 01/12) não testa de novo', async (t) => {
  const { lan } = await montar(t);
  const { resumoDoCelular } = await import('../public/js/marca-aparelho.js');
  const a15 = { gpu: 'Mali-G57 MC2', dpr: 2.356250047683716, nucleos: 8, memoria: 4 };
  const deitado = resumoDoCelular({ ...a15, largura: 994, altura: 459 });
  assert.equal(resumoDoCelular({ ...a15, largura: 459, altura: 994 }), deitado);
  assert.ok(lan.comecarTeste('principal', 'arthur fernando', ['ip:177.137.24.225', `cel:${deitado}@177.137.24`], 300_000));
  assert.equal(lan.teste('principal', 'arthurfernadofernand', ['ip:177.137.24.240', 'ap:novonavegador1', `cel:${deitado}@177.137.24`]).outra, 'cel');
  // o mesmo modelo em outra faixa (outra pessoa com um A15) testa
  assert.deepEqual(lan.teste('principal', 'outra', ['ip:189.1.2.3', `cel:${deitado}@189.1.2`]), {});
});
