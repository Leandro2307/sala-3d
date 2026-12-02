// O nome do Instagram de quem veio pela campanha: o botão da DM leva ao site com ?ig={{nome}} (a ferramenta de
// mensagens troca pelo nome da pessoa). Fica guardado neste navegador por 30 dias (a pessoa pode voltar sem o link)
// e vai no join: o servidor grava com a conta (server.js guardarIg), o modal da lan house mostra em "Quem já usou
// o teste grátis" e o webhook do fim do teste leva junto.
const CHAVE = 'sala3d-ig';
const VALE_MS = 30 * 86400_000;

function doLink() {
  try {
    const v = (new URLSearchParams(location.search).get('ig') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    // {{nome}} sem trocar (a ferramenta não preencheu): não vale
    if (v && !/[{}]/.test(v)) localStorage.setItem(CHAVE, JSON.stringify({ ig: v, em: Date.now() }));
  } catch { /* sem armazenamento */ }
}
doLink();

export function origemIg() {
  try {
    const g = JSON.parse(localStorage.getItem(CHAVE) || 'null');
    return g?.ig && Date.now() - g.em < VALE_MS ? g.ig : null;
  } catch {
    return null;
  }
}
