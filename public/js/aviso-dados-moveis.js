// Aviso dos dados móveis no /jogar (pedido do usuário, 2026-12-01): no 4G/5G a experiência não é garantida, no
// Wi-Fi sim. Antes do diagnóstico da conexão, quem está nos dados móveis vê o aviso vermelho e escolhe: troca
// para o Wi-Fi (o aviso some sozinho quando a rede troca, e o diagnóstico mede o Wi-Fi) ou segue assim mesmo,
// sabendo que não vai ser ótimo. No meio do jogo, se o aparelho sair do Wi-Fi para os dados móveis, uma faixa
// vermelha avisa, sem tapar o jogo.
//
// Quem diz a rede: navigator.connection.type ('cellular' ou 'wifi'), que o Chrome do Android e o navegador
// de dentro do Instagram dão (relatórios de 2026-11-28 a 12-01: todos os Android traziam). O iPhone (Safari)
// não diz: lá o aviso não aparece.

export const tipoDeRede = () => (typeof navigator !== 'undefined' && navigator.connection?.type) || null;
export const nosDadosMoveis = () => tipoDeRede() === 'cellular';

const CSS = `
.dm-fundo { position: fixed; inset: 0; z-index: 2147483000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(8, 0, 0, 0.72); backdrop-filter: blur(3px); }
.dm-caixa { width: min(460px, 100%); max-height: calc(100% - 8px); overflow: auto; padding: 18px 18px 16px; border: 2px solid #ff3b3b; border-radius: 16px; background: #2a0707; color: #fff; box-shadow: 0 0 0 4px rgba(255, 59, 59, 0.18), 0 18px 50px rgba(0, 0, 0, 0.6); font: 14px/1.45 system-ui, sans-serif; text-align: left; }
.dm-caixa h2 { display: flex; align-items: center; gap: 10px; margin: 0 0 8px; color: #ff5252; font-size: 19px; line-height: 1.2; }
.dm-caixa h2 i { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: #ff3b3b; color: #2a0707; font-style: normal; font-weight: 900; }
.dm-caixa p { margin: 0 0 8px; }
.dm-caixa strong { color: #ff8a8a; }
.dm-caixa .dm-ok { color: #7dffa8; }
.dm-botoes { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.dm-botoes button { min-height: 46px; padding: 10px 14px; border-radius: 12px; font: 700 15px system-ui, sans-serif; cursor: pointer; touch-action: manipulation; }
.dm-troquei { border: 0; background: #ff3b3b; color: #fff; }
.dm-segue { border: 1.5px solid rgba(255, 255, 255, 0.35); background: transparent; color: #ffd0d0; }
.dm-espera { margin-top: 10px; color: #ffb3b3; font-size: 12.5px; }
.dm-faixa { position: fixed; left: 50%; top: max(8px, env(safe-area-inset-top)); transform: translateX(-50%); z-index: 2147483000; width: max-content; max-width: calc(100% - 16px); padding: 9px 14px; border-radius: 12px; background: #d71f1f; color: #fff; font: 700 13.5px/1.35 system-ui, sans-serif; text-align: center; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5); pointer-events: none; }
`;
let estilo = null;
const comEstilo = () => {
  if (estilo) return;
  estilo = document.createElement('style');
  estilo.textContent = CSS;
  document.head.append(estilo);
};

const FAIXA_MS = 9000;
// em tela cheia só aparece o que está dentro do elemento em tela cheia (o painel do teste faz o mesmo com o #focus)
const raiz = () => document.fullscreenElement || document.webkitFullscreenElement || document.body;

export class AvisoDadosMoveis {
  // onEvento(texto, dados): o relatório; noJogo(): o jogo está na tela (aí só a faixa, sem tapar)
  constructor({ onEvento = null, noJogo = () => false } = {}) {
    Object.assign(this, { onEvento, noJogo });
    this.aceitou = false; // seguiu nos dados móveis (vale até a página recarregar)
    this.el = null;
    this.espera = null; // { p, ok }: quem espera a decisão (pedir)
    this.ultimo = tipoDeRede();
    navigator.connection?.addEventListener?.('change', () => this.mudou());
  }

  get aberto() { return !!this.el; }

  // falta a pessoa decidir: está nos dados móveis e ainda não aceitou
  precisa() { return nosDadosMoveis() && !this.aceitou; }

  // Mostra o aviso (se precisa) e resolve quando a pessoa troca para o Wi-Fi ('wifi') ou segue ('aceitou');
  // sem dados móveis, resolve na hora ('nada').
  pedir() {
    if (!this.precisa()) return Promise.resolve(this.aceitou && nosDadosMoveis() ? 'aceitou' : 'nada');
    if (this.espera) return this.espera.p;
    let ok;
    const p = new Promise((r) => { ok = r; });
    this.espera = { p, ok };
    this.abrir();
    return p;
  }

  abrir() {
    comEstilo();
    const el = document.createElement('div');
    el.className = 'dm-fundo';
    el.innerHTML = `<div class="dm-caixa" role="alertdialog" aria-modal="true" aria-labelledby="dm-titulo" aria-describedby="dm-texto">
<h2 id="dm-titulo"><i aria-hidden="true">!</i>Você está nos dados móveis (4G/5G)</h2>
<div id="dm-texto"><p>Nos dados móveis a experiência <strong>não é garantida</strong>: a imagem pode travar, atrasar ou ficar borrada, e o jogo gasta bastante da sua franquia.</p>
<p>No <b class="dm-ok">Wi-Fi a experiência é garantida</b>. Troque para o Wi-Fi para jogar do jeito certo.</p></div>
<div class="dm-botoes"><button type="button" class="dm-troquei">Já troquei para o Wi-Fi</button><button type="button" class="dm-segue">Continuar nos dados móveis (sem garantia)</button></div>
<p class="dm-espera" hidden>Ainda nos dados móveis. Ligue o Wi-Fi do celular e espere conectar: este aviso fecha sozinho.</p></div>`;
    raiz().append(el);
    this.el = el;
    this.abertoEm = performance.now();
    el.querySelector('.dm-troquei').addEventListener('click', () => {
      if (!nosDadosMoveis()) return this.fechar('wifi');
      el.querySelector('.dm-espera').hidden = false;
      this.onEvento?.('rede: disse que trocou, mas ainda nos dados móveis');
    });
    el.querySelector('.dm-segue').addEventListener('click', () => {
      this.aceitou = true;
      this.fechar('aceitou');
    });
    this.onEvento?.('rede: dados móveis — aviso mostrado', { tipo: tipoDeRede(), efetivo: navigator.connection?.effectiveType ?? null });
  }

  fechar(como) {
    if (!this.el) return;
    const ms = Math.round(performance.now() - this.abertoEm);
    this.el.remove();
    this.el = null;
    this.onEvento?.(como === 'wifi' ? 'rede: trocou para o Wi-Fi depois do aviso' : 'rede: seguiu nos dados móveis (sem garantia)', { aposMs: ms });
    const e = this.espera;
    this.espera = null;
    e?.ok(como);
  }

  // a rede do aparelho trocou
  mudou() {
    const agora = tipoDeRede();
    const antes = this.ultimo;
    this.ultimo = agora;
    if (agora === antes) return;
    if (this.el && agora !== 'cellular') return this.fechar('wifi');
    if (agora === 'cellular') {
      this.onEvento?.('rede: o aparelho passou para os dados móveis', { de: antes });
      if (this.noJogo()) this.faixa();
    }
  }

  // no jogo: a faixa vermelha por alguns segundos, sem tapar os controles
  faixa() {
    comEstilo();
    this.faixaEl?.remove();
    const f = document.createElement('div');
    f.className = 'dm-faixa';
    f.setAttribute('role', 'alert');
    f.textContent = 'Você saiu do Wi-Fi: nos dados móveis a experiência não é garantida. Volte para o Wi-Fi.';
    raiz().append(f);
    this.faixaEl = f;
    clearTimeout(this.faixaT);
    this.faixaT = setTimeout(() => { f.remove(); if (this.faixaEl === f) this.faixaEl = null; }, FAIXA_MS);
  }
}
