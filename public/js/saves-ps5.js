// Saves do combo do GTA 6 no PS5 direto (pedido do usuário em 2026-12-03). O dono fazia à mão: no fim da vez
// salvava o jogo da pessoa por cima do save dela e mandava a data e a hora novas; no começo da próxima vez
// carregava o save de quem chegava (ou o save geral, sem ninguém com save). Aqui o PC da casa faz o mesmo
// apertando os botões (Ps5Nativo.tocar) e LENDO a imagem do PS5 (tesseract.js, o leitor de texto, no navegador).
//
// O caminho no GTA 6 (visto à mão em 2026-12-03):
//   Options → lista de pausa (Mapa, Jogo, Loja…) → "Jogo" → ✕ → Salvar jogo / Carregar um jogo / Iniciar um novo jogo
//   Carregar: lista por data (mais novo em cima; o "(Salvamento automático)" entra no meio pela data dele) →
//     ✕ na linha → "CARREGAR JOGO?" → ✕ → ~20 s carregando.
//   Salvar: 15 espaços ("Compartimento vazio" nos livres), também por data → ✕ (Sobrescrever) →
//     "SOBRESCREVER JOGO SALVO? '<nome>' (<data hora>) …" → ✕. O save novo ganha a hora do relógio e sobe ao topo.
//   Em missão: o "Salvar jogo" fica apagado e o lado direito da pausa mostra Reiniciar checkpoint / Reiniciar
//     missão / Abandonar missão. Para salvar, abandona a missão antes (o que foi feito dentro dela se perde).
//   Na lista o □ EXCLUI o save: daqui nunca se aperta o □.
//
// Nada é apertado às cegas: cada passo lê a tela antes, a linha só leva o ✕ depois de a data dela ser lida
// duas vezes igual à procurada, e o "sobrescrever" só é confirmado se a data da pergunta for a do dono do save.
// A posição da linha nunca é contada (a ordem muda a cada save).

import { jogoNaTela } from './avisos-botoes.js';

const TESS_URL = '/vendor/tesseract/tesseract.esm.min.js';
const BIT_X = 1 << 0, BIT_O = 1 << 1, BIT_OPTIONS = 1 << 9;
const BIT_CIMA = 1 << 12, BIT_BAIXO = 1 << 13, BIT_DIREITA = 1 << 15;
const PAUSA_MS = 450; // depois de um toque, quanto espera a tela mudar antes de ler (o menu anda na hora)
const TELA_W = 1280; // a leitura da tela inteira: menor que 1920 lê ~2x mais rápido; a linha marcada é lida em 1920
const LISTA_MAX_MS = 12_000; // do ✕ no menu Jogo até a lista de saves aparecer
const CARREGANDO_MAX_MS = 120_000; // carregar um save leva ~20 s; com o PS5 ocupado, até 2 min
const LINHAS_MAX = 18; // 15 espaços + o automático + folga: mais que isso a lista não andou

const TRABALHO_MAX_MS = 5 * 60_000; // o trabalho inteiro: passou disso, desiste e solta quem joga
const LEITOR_MAX_MS = 90_000; // abrir o leitor (a 1ª vez baixa o português)
const LER_MAX_MS = 20_000; // uma leitura da tela

const sono = (ms) => new Promise((r) => setTimeout(r, ms));
// a promessa ou o erro "demorou" depois de ms
const comPrazo = (p, ms, oQue) => Promise.race([p, new Promise((_, nao) => setTimeout(() => nao(new Error(`${oQue} demorou mais de ${Math.round(ms / 1000)} s`)), ms))]);
const sem = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// "03/12/26 07:28" (ou como o leitor deixar: "03/12/26 0728", "07.28", "| 03/12/26 07:28 |") → "03/12/26 07:28"
export function dataDoTexto(txt) {
  const m = /(\d{2})\s*[/|\\l1I.-]\s*(\d{2})\s*[/|\\l1I.-]\s*(\d{2})\s+(\d{2})\s*[:.;,]?\s*(\d{2})(?!\d)/.exec(String(txt || ''));
  if (!m) return null;
  const [dd, mm, aa, hh, mi] = m.slice(1).map(Number);
  if (dd < 1 || dd > 31 || mm < 1 || mm > 12 || hh > 23 || mi > 59) return null;
  return `${m[1]}/${m[2]}/${m[3]} ${m[4]}:${m[5]}`;
}
// "dd/mm/aa hh:mm" → número que cresce com o tempo (para saber se a lista já passou da data procurada)
export const ordemDaData = (d) => {
  const m = /^(\d{2})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})$/.exec(d || '');
  return m ? Number(m[3] + m[2] + m[1] + m[4] + m[5]) : null;
};

export class SavesPs5 {
  // ps5: o Ps5Nativo (tocar, quadroAgora, prender/soltar quem joga); onEvento(texto, dados): relatório;
  // aoMudar(estado): o painel e o servidor sabem o passo
  constructor({ ps5, onEvento, aoMudar }) {
    Object.assign(this, { ps5, onEvento, aoMudar });
    this.ocupado = false;
    this.passo = '';
    this.leitor = null;
  }

  log(texto, dados) {
    if (this.parar && this.ocupado) throw new Error('parado');
    this.passo = texto;
    // o tempo de cada passo desde o começo do trabalho (o servidor guarda o último, para ver onde demora)
    const seg = this.t0 ? Math.round((performance.now() - this.t0) / 100) / 10 : 0;
    if (this.passos && this.passos.length < 80) this.passos.push({ s: seg, t: String(texto).slice(0, 120) });
    console.log('[saves]', `${seg}s`, texto, dados || '');
    this.onEvento?.(`saves: ${texto}`, dados);
    this.aoMudar?.(`${texto} · ${seg}s`);
  }

  async leitorPronto() {
    if (this.leitor) return this.leitor;
    return comPrazo(this.abrirLeitor(), LEITOR_MAX_MS, 'abrir o leitor de texto');
  }

  async abrirLeitor() {
    if (this.leitor) return this.leitor;
    if (!this.abrindoLeitor) {
      this.abrindoLeitor = (async () => {
        const T = await import(TESS_URL);
        const criar = T.createWorker || T.default?.createWorker;
        // o núcleo (wasm) e o trabalhador saem deste site; o idioma vem uma vez da internet e fica guardado
        const w = await criar('por', 1, { workerPath: '/vendor/tesseract/worker.min.js', corePath: '/vendor/tesseract-core/' });
        this.leitor = w;
        return w;
      })().finally(() => { this.abrindoLeitor = null; });
    }
    return this.abrindoLeitor;
  }

  // ---------------------------------------------------------------- olhar a tela
  // o quadro do PS5 agora, numa tela (canvas) do tamanho dele (até 1920 de largura)
  async quadro(maxW = 1920) {
    const c = await this.ps5.quadroAgora(maxW);
    if (!c) throw new Error('sem imagem do PS5');
    return c;
  }

  // o texto da tela inteira: [{ t, y, x }] (y e x em fração da altura e da largura)
  async lerTela() {
    const c = await this.quadro(TELA_W);
    const w = await this.leitorPronto();
    const { data } = await comPrazo(w.recognize(c), LER_MAX_MS, 'ler a tela');
    return (data.lines || []).map((l) => ({ t: l.text.trim(), y: (l.bbox.y0 + l.bbox.y1) / 2 / c.height, x: l.bbox.x0 / c.width, conf: l.confidence }))
      .filter((l) => l.t);
  }

  // a barra branca da linha marcada numa lista (a coluna da esquerda, ou a da direita em missão)
  barra(img, x0f = 0.02, x1f = 0.24) {
    const { width: W, height: H, data: d } = img;
    let y0 = -1;
    for (let y = Math.round(H * 0.1); y < H * 0.92; y++) {
      let claros = 0, n = 0;
      for (let x = Math.round(W * x0f); x < W * x1f; x += 2) { const i = (y * W + x) * 4; n++; if (Math.min(d[i], d[i + 1], d[i + 2]) > 170) claros++; }
      const cheia = claros / n >= 0.45;
      if (cheia && y0 < 0) y0 = y;
      if (!cheia && y0 >= 0) {
        if (y - y0 >= H * 0.025) return { y0, y1: y };
        y0 = -1;
      }
    }
    return null;
  }

  // o texto da linha marcada: o nome e a data (texto escuro na barra clara: binariza "mais escuro que o fundo")
  async lerBarra(lado = 'esquerda') {
    const c = await this.quadro();
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const b = lado === 'direita' ? this.barra(img, 0.76, 0.97) : this.barra(img);
    if (!b) return null;
    const x0 = Math.round(c.width * (lado === 'direita' ? 0.55 : 0.01)), x1 = Math.round(c.width * (lado === 'direita' ? 0.99 : 0.56));
    const y0 = Math.max(0, b.y0 - 4), h = Math.min(c.height - y0, b.y1 - b.y0 + 8), w = x1 - x0;
    const recorte = new OffscreenCanvas(w, h);
    const rc = recorte.getContext('2d', { willReadFrequently: true });
    rc.filter = 'grayscale(1)';
    rc.drawImage(c, x0, y0, w, h, 0, 0, w, h);
    const cinza = rc.getImageData(0, 0, w, h);
    rc.filter = 'grayscale(1) blur(10px)';
    rc.drawImage(c, x0, y0, w, h, 0, 0, w, h);
    const fundo = rc.getImageData(0, 0, w, h);
    const o = rc.createImageData(w, h);
    for (let i = 0; i < o.data.length; i += 4) {
      const v = fundo.data[i] - cinza.data[i] > 25 ? 0 : 255;
      o.data[i] = o.data[i + 1] = o.data[i + 2] = v;
      o.data[i + 3] = 255;
    }
    rc.filter = 'none';
    rc.putImageData(o, 0, 0);
    const leitor = await this.leitorPronto();
    const { data } = await comPrazo(leitor.recognize(recorte), LER_MAX_MS, 'ler a linha');
    const t = (data.text || '').replace(/\s+/g, ' ').trim();
    const s = sem(t);
    return { t, data: dataDoTexto(t), auto: /salvamento|automatic/.test(s), vazio: /vazio|compartimento/.test(s), meio: (b.y0 + b.y1) / 2 / c.height };
  }

  // a estrela do canto (o jogo na tela, fora dos menus): a mesma olhada do mapa (avisos-botoes.js), em 960 de largura
  async estrela() {
    const c = await this.ps5.quadroAgora(960);
    if (!c) return false;
    return jogoNaTela(c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height));
  }

  // que tela é esta (pelo texto)
  async qualTela() {
    const linhas = await this.lerTela();
    const tudo = sem(linhas.map((l) => l.t).join('\n'));
    const topo = sem(linhas.filter((l) => l.y < 0.13).map((l) => l.t).join(' '));
    // as listas de Carregar e Salvar: o título lá em cima, ou várias linhas com data (o título às vezes não é lido)
    const comData = linhas.filter((l) => dataDoTexto(l.t) || /compartimento vazio/.test(sem(l.t))).length;
    let tela = 'jogo';
    if (/sobrescrever jogo/.test(tudo)) tela = 'pergunta-sobrescrever'; // a lista também diz "Sobrescrever" (no rodapé)
    else if (/carregar jogo\s*\?/.test(tudo)) tela = 'pergunta-carregar';
    else if (/novo jogo[^\n]*\?/.test(tudo) && !/carregar um jogo/.test(tudo)) tela = 'pergunta-novo';
    else if (/abandonar/.test(tudo) && /\?/.test(tudo) && !/reiniciar checkpoint/.test(tudo)) tela = 'pergunta-abandonar';
    else if (/salvar/.test(topo) && !/carregar um jogo/.test(tudo)) tela = 'lista-salvar';
    else if (/carregar/.test(topo) && !/carregar um jogo/.test(tudo)) tela = 'lista-carregar';
    else if (comData >= 3) tela = /compartimento vazio/.test(tudo) ? 'lista-salvar' : 'lista';
    else if (/carregar um jogo/.test(tudo) && /novo jogo/.test(tudo)) tela = 'menu-jogo';
    else if (/estudio de fotos|configura/.test(tudo) && /loja|ajuda/.test(tudo)) tela = 'pausa';
    const missao = /abandonar missao/.test(tudo);
    return { tela, missao, linhas, texto: tudo };
  }

  async tocar(bit, espera = PAUSA_MS) {
    if (this.parar) throw new Error('parado');
    this.ps5.tocar(bit);
    await sono(espera);
  }

  // ---------------------------------------------------------------- os caminhos
  // da tela em que estiver até a lista "Jogo" (Salvar / Carregar / Novo)
  // Passando pela pausa, anota se está em missão (this.viuMissao: o lado direito mostra "Abandonar missão")
  async irAoMenuJogo() {
    this.viuMissao = undefined;
    for (let i = 0; i < 14; i++) {
      const { tela, missao } = await this.qualTela();
      if (tela === 'menu-jogo') return true;
      if (tela === 'jogo') { await this.tocar(BIT_OPTIONS, 900); continue; }
      if (tela === 'pausa') {
        this.viuMissao = missao;
        const b = await this.lerBarra();
        const s = sem(b?.t);
        if (/jogo/.test(s)) { await this.tocar(BIT_X, 800); continue; }
        await this.tocar(/mapa/.test(s) ? BIT_BAIXO : BIT_CIMA);
        continue;
      }
      // numa lista de dentro ou numa pergunta: volta
      await this.tocar(BIT_O, 900);
    }
    throw new Error('não cheguei ao menu Jogo');
  }

  // em missão o "Salvar jogo" fica apagado: abandona a missão pela pausa (lado direito)
  async abandonarMissao() {
    this.log('em missão: abandonando para poder salvar');
    for (let i = 0; i < 8; i++) {
      const { tela, missao } = await this.qualTela();
      if (tela === 'jogo') { await this.tocar(BIT_OPTIONS, 1200); continue; }
      if (tela === 'pergunta-abandonar') { await this.tocar(BIT_X, 1500); break; }
      if (tela !== 'pausa') { await this.tocar(BIT_O, 900); continue; }
      if (!missao) return true; // já saiu da missão
      // o lado direito: → entra nele, ↓ até "Abandonar missão", ✕
      const b = await this.lerBarra('direita');
      if (!b) { await this.tocar(BIT_DIREITA); continue; }
      if (/abandonar/.test(sem(b.t))) { await this.tocar(BIT_X, 1200); continue; }
      await this.tocar(BIT_BAIXO);
    }
    // a pergunta foi respondida (ou não houve): espera voltar ao jogo fora da missão
    const fim = performance.now() + 60_000;
    while (performance.now() < fim) {
      await sono(1500);
      const { tela, missao } = await this.qualTela();
      if (tela === 'pergunta-abandonar') { await this.tocar(BIT_X, 1500); continue; }
      if (tela === 'jogo' && !missao) return true;
      if (tela === 'pausa' && !missao) return true;
    }
    throw new Error('a missão não foi abandonada');
  }

  // no menu Jogo, desce (ou sobe) até o item que tem a palavra
  async escolherNoMenuJogo(palavra) {
    for (let i = 0; i < 6; i++) {
      const b = await this.lerBarra();
      const s = sem(b?.t);
      if (s.includes(palavra)) { await this.tocar(BIT_X, 1200); return true; }
      // a ordem é Salvar, Carregar, Novo
      const ordem = ['salvar', 'carregar', 'novo'];
      const aqui = ordem.findIndex((p) => s.includes(p));
      await this.tocar(aqui >= 0 && aqui > ordem.indexOf(palavra) ? BIT_CIMA : BIT_BAIXO);
    }
    throw new Error(`não achei "${palavra}" no menu Jogo`);
  }

  // anda na lista (Carregar ou Salvar) até a linha que cumpre achou(linha); a linha é lida 2 vezes antes do ✕
  // linhas: a leitura da tela com a lista (de esperarLista). Se a linha procurada aparece nela, desce direto até
  // perto dela (uma antes) em vez de ler linha por linha; a confirmação (2 leituras) é a mesma
  async acharNaLista(achou, nome, linhas) {
    let antes = null, iguais = 0;
    this.primeira = null;
    for (let i = 0; i < LINHAS_MAX; i++) {
      const b = await this.lerBarra();
      if (i === 0) this.primeira = b;
      if (b && achou(b)) {
        await sono(150);
        const b2 = await this.lerBarra();
        if (b2 && achou(b2)) return b2;
      }
      // a 1ª não é: lê a lista uma vez e desce direto até uma antes da procurada (a confirmação é a mesma)
      if (i === 0) {
        let pulo = 0;
        try { pulo = await this.quantoDescer(achou, linhas); } catch { pulo = 0; }
        if (pulo > 1) {
          this.log(`a linha está ${pulo} abaixo: descendo ${pulo - 1} direto`);
          for (let k = 0; k < pulo - 1; k++) await this.tocar(BIT_BAIXO, 220);
          await sono(250);
          antes = null;
          continue;
        }
      }
      // a lista não andou (fim dela ou a leitura falhou duas vezes no mesmo lugar)
      const chave = b ? `${b.t}|${b.meio.toFixed(3)}` : null;
      if (chave && chave === antes) { if (++iguais >= 2) break; } else iguais = 0;
      antes = chave;
      await this.tocar(BIT_BAIXO, 400);
    }
    throw new Error(`não achei ${nome} na lista`);
  }

  // quantas linhas abaixo da marcada está a procurada, pela leitura da tela inteira (0: não sei)
  async quantoDescer(achou, linhas) {
    linhas ??= (await this.lerRecorte(0, 0.08, 0.56, 0.96)).linhas;
    const doTexto = (t) => { const s = sem(t); return { t, data: dataDoTexto(t), auto: /salvamento|automatic/.test(s), vazio: /vazio|compartimento/.test(s) }; };
    const comData = linhas.filter((l) => l.x < 0.5 && (dataDoTexto(l.t) || /compartimento vazio/.test(sem(l.t)))).sort((a, b) => a.y - b.y);
    if (comData.length < 2) return 0;
    const alvo = comData.find((l) => achou(doTexto(l.t)));
    if (!alvo) return 0;
    const passos = comData.slice(1).map((l, i) => l.y - comData[i].y).filter((d) => d > 0.01).sort((a, b) => a - b);
    if (!passos.length) return 0;
    const altura = passos[0]; // a menor distância entre duas linhas lidas = uma linha
    const c = await this.quadro();
    const img = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
    const b = this.barra(img);
    if (!b) return 0;
    const meio = (b.y0 + b.y1) / 2 / c.height;
    const n = Math.round((alvo.y - meio) / altura);
    return n > 0 && n < LINHAS_MAX ? n : 0;
  }

  // espera o jogo voltar depois de carregar (a tela de carregamento não tem texto de menu)
  async esperarJogo() {
    const fim = performance.now() + CARREGANDO_MAX_MS;
    await sono(4000);
    // a estrela do canto (olhada barata, sem o leitor) 2x seguidas = o jogo voltou; o leitor só de vez em quando
    // (a pergunta de carregar ainda na tela, ou uma cena sem o HUD)
    let jogo = 0, estrelas = 0, naLista = 0;
    for (let i = 1; performance.now() < fim; i++) {
      if (await this.estrela()) { if (++estrelas >= 2) return true; } else estrelas = 0;
      if (i % 5 === 0) {
        const { tela } = await this.qualTela();
        if (tela === 'pergunta-carregar' || tela === 'pergunta-novo') { await this.tocar(BIT_X, 2000); continue; }
        if (tela.startsWith('lista') && ++naLista >= 2) throw new Error('a lista continua na tela: não carregou');
        if (tela === 'menu-jogo' && ++naLista >= 2) throw new Error('o menu Jogo continua na tela');
        jogo = tela === 'jogo' ? jogo + 1 : 0;
        if (jogo >= 3) return true; // sem a estrela (HUD escondido numa cena), mas sem menu também
      }
      await sono(700);
    }
    throw new Error('o jogo não voltou depois de carregar');
  }

  // depois do ✕ no menu Jogo a lista leva uns segundos para aparecer (o jogo lê os saves): espera por ela.
  // Sem ela no prazo, o erro leva o que foi lido na tela (para saber onde parou)
  // Olha só a linha marcada (~1 s; a tela inteira leva 4–5 s no PC da casa): com data, é a lista
  async esperarLista(tipo, max = LISTA_MAX_MS) {
    const fim = performance.now() + max;
    let vezes = 0;
    while (performance.now() < fim) {
      const b = await this.lerBarra();
      if (this.telaDaBarra(b) === 'lista') return null;
      if (++vezes === 2) this.log(`esperando a lista de ${tipo}`);
      await sono(300);
    }
    const ultima = await this.qualTela();
    if (ultima.tela === `lista-${tipo}` || ultima.tela === 'lista') return ultima.linhas;
    const lido = (ultima?.texto || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    console.log('[saves] lista não apareceu; texto lido:', ultima?.texto);
    throw new Error(`esperava a lista de ${tipo} e vi "${ultima?.tela}" (lido: ${lido || 'nada'})`);
  }

  // um pedaço da tela lido (x0..x1, y0..y1 em fração): { texto (sem acento, minúsculo), linhas [{ t, y, x }] }
  async lerRecorte(x0, y0, x1, y1, maxW = TELA_W) {
    const c = await this.quadro(maxW);
    const X0 = Math.round(c.width * x0), Y0 = Math.round(c.height * y0);
    const w = Math.round(c.width * x1) - X0, h = Math.round(c.height * y1) - Y0;
    const r = new OffscreenCanvas(w, h);
    r.getContext('2d').drawImage(c, X0, Y0, w, h, 0, 0, w, h);
    const leitor = await this.leitorPronto();
    const { data } = await comPrazo(leitor.recognize(r), LER_MAX_MS, 'ler um pedaço da tela');
    const linhas = (data.lines || []).map((l) => ({ t: l.text.trim(), y: (Y0 + (l.bbox.y0 + l.bbox.y1) / 2) / c.height, x: (X0 + l.bbox.x0) / c.width })).filter((l) => l.t);
    return { texto: sem(linhas.map((l) => l.t).join('\n')), linhas };
  }

  // o que a linha marcada diz da tela, sem ler a tela inteira: null = não sei
  telaDaBarra(b) {
    if (!b) return null;
    const s = sem(b.t);
    if (/salvar jogo|carregar um jogo|novo jogo/.test(s)) return 'menu-jogo';
    if (b.data || b.vazio || b.auto) return 'lista';
    if (/^\W*(mapa|jogo|loja|ajuda|estudio|fotos|configura)/.test(s)) return 'pausa';
    return null;
  }

  // O caminho de sempre (passado pelo dono em 2026-12-04), apertado direto e conferido só na chegada:
  //   do jogo: Options → ↓ (Jogo) → ✕ → [Salvar: ✕] ou [Carregar: ↓ ✕]
  //   da lista de salvar (logo depois de salvar): ○ (menu Jogo, em "Salvar jogo") → ↓ → ✕ (Carregar)
  // true = chegou à lista; false = o caminho lendo a tela (missão, menu já aberto, outra coisa na tela)
  async atalho(tipo) {
    const daLista = this.onde === 'lista-salvar';
    this.onde = null;
    if (daLista) {
      this.log(`atalho: ○ ↓ ✕ (carregar)`);
      await this.tocar(BIT_O, 900);
    } else {
      const t = this.telaDaBarra(await this.lerBarra());
      if (t) {
        // um menu já aberto (de antes, ou o teste): anda pela linha marcada até o item, sem ler a tela inteira
        this.log(`atalho pelo menu: a tela já é "${t}"`);
        if (!(await this.menuJogoPelaBarra())) { this.log('sem atalho: não cheguei ao menu Jogo pela linha marcada'); return false; }
        try { await this.escolherNoMenuJogo(tipo); } catch { return false; }
        return this.chegouNaLista(tipo);
      }
      this.log(`atalho: Options ↓ ✕ ${tipo === 'salvar' ? '✕' : '↓ ✕'}`);
      await this.tocar(BIT_OPTIONS, 1000);
      await this.tocar(BIT_BAIXO, 350);
      await this.tocar(BIT_X, 900);
    }
    if (tipo === 'carregar') await this.tocar(BIT_BAIXO, 350);
    await this.tocar(BIT_X, 1000);
    return this.chegouNaLista(tipo);
  }

  async chegouNaLista(tipo) {
    try {
      await this.esperarLista(tipo, 7000);
      return true;
    } catch (err) {
      this.log(`o atalho não chegou à lista de ${tipo}: vai lendo a tela`);
      return false;
    }
  }

  // de uma lista ou da pausa até o menu Jogo só pela linha marcada (~1 s cada); false = outra coisa na tela
  async menuJogoPelaBarra() {
    for (let i = 0; i < 8; i++) {
      const b = await this.lerBarra();
      const t = this.telaDaBarra(b);
      if (t === 'menu-jogo') return true;
      if (t === 'lista') { await this.tocar(BIT_O, 800); continue; }
      if (t !== 'pausa') return false;
      const s = sem(b.t);
      if (/^\W*jogo/.test(s)) { await this.tocar(BIT_X, 800); continue; }
      await this.tocar(/mapa/.test(s) ? BIT_BAIXO : BIT_CIMA);
    }
    return false;
  }

  // ---------------------------------------------------------------- o que o servidor pede
  // salva o jogo de agora por cima de "data" (o save da pessoa) ou num espaço vazio (data null).
  // protegidas: as datas que nunca podem ser sobrescritas (o geral e os saves dos outros). → a data nova
  async salvar({ data, protegidas = [] }, teste = false) {
    let linhas = null;
    if (!(await this.atalho('salvar'))) {
      await this.irAoMenuJogo();
      // em missão (o "Salvar jogo" apagado): abandona e volta ao menu. A pausa já foi vista no caminho (viuMissao);
      // só se o menu Jogo já estava aberto volta à pausa para olhar
      if (this.viuMissao === true || (this.viuMissao === undefined && (await this.emMissao()))) {
        await this.abandonarMissao();
        await this.irAoMenuJogo();
      }
      await this.escolherNoMenuJogo('salvar');
      linhas = await this.esperarLista('salvar');
    }
    const proibidas = new Set(protegidas.filter((p) => p && p !== data));
    let linha;
    try {
      linha = data ? await this.acharNaLista((b) => b.data === data && !b.auto, `o save ${data}`, linhas) : null;
    } catch {
      this.log(`o save ${data} não está na lista: vai num espaço vazio`);
    }
    // sem o save dela: o 1º espaço vazio (ficam depois dos usados, então segue descendo de onde está; com a lista
    // já no fim, a busca acima parou nele)
    if (!linha) linha = await this.acharNaLista((b) => b.vazio, 'um espaço vazio');
    if (linha.data && proibidas.has(linha.data)) throw new Error(`a linha ${linha.data} é de outra pessoa`);
    if (teste) {
      this.log(`teste: achei ${linha.vazio ? 'um espaço vazio' : linha.data} na lista de salvar (não salvei)`);
      this.onde = 'lista-salvar';
      return { data: linha.data, teste: true };
    }
    this.log(`salvando ${linha.vazio ? 'num espaço vazio' : `por cima de ${linha.data}`}`);
    await this.tocar(BIT_X, 1000);
    // a pergunta (só por cima de um save): lê só o meio da tela e confere a data da pergunta antes do ✕
    for (let i = 0; i < 4; i++) {
      const v = await this.lerRecorte(0.1, 0.15, 0.9, 0.85);
      const k = v.linhas.findIndex((l) => /sobrescrever/.test(sem(l.t)));
      if (k >= 0 && /sobrescrever jogo|\?/.test(sem(v.linhas[k].t))) {
        // a data da pergunta: nas linhas logo abaixo do título (a lista atrás pode aparecer no recorte)
        const y = v.linhas[k].y;
        const d = v.linhas.filter((l) => l.y >= y - 0.01 && l.y <= y + 0.2).map((l) => dataDoTexto(l.t)).find(Boolean);
        if (linha.data && d && d !== linha.data) { await this.tocar(BIT_O); throw new Error(`a pergunta é de ${d}, não de ${linha.data}`); }
        if (d && proibidas.has(d)) { await this.tocar(BIT_O); throw new Error(`${d} é de outra pessoa`); }
        this.log(`confirmando por cima de ${d || linha.data}`);
        await this.tocar(BIT_X, 1500);
        break;
      }
      if (this.telaDaBarra(await this.lerBarra()) === 'lista') break; // sem pergunta (espaço vazio): já salvou
      await sono(400);
    }
    // o save novo sobe ao topo, marcado: a data dele é a nova data da pessoa. Espera ele aparecer (a lista pode
    // voltar antes de o save terminar): a data do topo tem que ser outra que a de antes e a da linha usada
    const velha = this.primeira && !this.primeira.auto ? this.primeira.data : null;
    let topo = null;
    for (let i = 0; i < 10; i++) {
      await sono(600);
      const b = await this.lerBarra(); // depois de salvar, a lista volta marcada no topo (no save novo)
      if (b?.data && !b.auto && b.data !== linha.data && b.data !== velha) { topo = b; break; }
    }
    const nova = topo?.data;
    if (!nova) throw new Error('salvou, mas não consegui ler a data nova');
    this.log(`salvo: ${nova}`, { nome: topo.t });
    this.onde = 'lista-salvar'; // o carregar seguinte sai daqui: ○ ↓ ✕
    const nome = topo.t.replace(dataDoTexto(topo.t) ? /\d{2}\s*\/.*$/ : /$^/, '').replace(/^[^\p{L}\d(]+/u, '').trim();
    return { data: nova, nome };
  }

  // carrega o save de "data" (de quem chega, ou o geral)
  async carregar({ data }, teste = false) {
    let linhas = null;
    if (!(await this.atalho('carregar'))) {
      await this.irAoMenuJogo();
      await this.escolherNoMenuJogo('carregar');
      linhas = await this.esperarLista('carregar');
    }
    await this.acharNaLista((b) => b.data === data && !b.auto, `o save ${data}`, linhas);
    if (teste) {
      this.log(`teste: achei ${data} na lista de carregar (não carreguei)`);
      return { data, teste: true };
    }
    // ✕ na linha → "Carregar jogo?" → ✕ (Sim); se a pergunta demorar, a espera do jogo ainda a confirma
    this.log(`carregando ${data}`);
    await this.tocar(BIT_X, 1100);
    await this.tocar(BIT_X, 1000);
    await this.esperarJogo();
    this.log(`carregado: ${data}`);
    return { data };
  }

  // começa um jogo novo (cliente novo do combo, pedido do dono em 2026-12-06). O caminho dele:
  //   do jogo: Options → ↓ (Jogo) → ✕ → ↑ (do "Salvar jogo" volta ao último, "Iniciar um novo jogo") → ✕ → ✕ (Sim)
  //   da lista de salvar (logo depois de salvar quem saiu): ○ (menu Jogo, em "Salvar jogo") → ↑ → ✕ → ✕
  // O ✕ no "novo jogo" só sai depois de a linha marcada dizer "novo jogo" (lida na hora)
  async novoJogo(teste = false) {
    const daLista = this.onde === 'lista-salvar';
    this.onde = null;
    if (daLista) {
      this.log('atalho: ○ ↑ ✕ ✕ (jogo novo)');
      await this.tocar(BIT_O, 900);
    } else if (!this.telaDaBarra(await this.lerBarra())) {
      this.log('atalho: Options ↓ ✕ ↑ ✕ ✕ (jogo novo)');
      await this.tocar(BIT_OPTIONS, 1000);
      await this.tocar(BIT_BAIXO, 350);
      await this.tocar(BIT_X, 900);
    }
    // conferido pela linha marcada; fora do menu Jogo, o caminho lendo a tela
    if (this.telaDaBarra(await this.lerBarra()) !== 'menu-jogo' && !(await this.menuJogoPelaBarra())) await this.irAoMenuJogo();
    if (!/novo/.test(sem((await this.lerBarra())?.t))) await this.tocar(BIT_CIMA, 450);
    if (teste) {
      const b = await this.lerBarra();
      if (!/novo/.test(sem(b?.t))) throw new Error(`esperava "Iniciar um novo jogo" marcado e li "${b?.t || 'nada'}"`);
      this.log('teste: "Iniciar um novo jogo" marcado (não apertei o ✕)');
      return { novo: true, teste: true };
    }
    await this.escolherNoMenuJogo('novo'); // lê a linha: só dá o ✕ em "novo jogo"
    this.log('jogo novo: confirmando');
    await this.tocar(BIT_X, 1500); // a pergunta (se demorar, a espera do jogo ainda a confirma)
    await this.esperarJogo();
    this.log('jogo novo começou');
    return { novo: true };
  }

  // do menu Jogo volta à pausa e olha o lado direito: em missão fica na pausa (true, para abandonar); fora dela
  // volta ao menu Jogo (false)
  async emMissao() {
    await this.tocar(BIT_O, 700);
    const { tela, missao } = await this.qualTela();
    if (tela === 'pausa' && missao) return true;
    await this.irAoMenuJogo();
    return false;
  }

  // fecha o menu e devolve o jogo (depois de salvar, quando não há nada para carregar)
  async fecharMenu() {
    this.onde = null;
    for (let i = 0; i < 8; i++) {
      let tela = this.telaDaBarra(await this.lerBarra());
      if (!tela) tela = (await this.estrela()) ? 'jogo' : (await this.qualTela()).tela;
      if (tela === 'jogo') { this.log('menu fechado'); return; }
      this.log(`fechando o menu (${tela})`);
      await this.tocar(tela === 'pausa' ? BIT_OPTIONS : BIT_O, 700);
    }
  }

  // um trabalho inteiro: { salvar: { data, protegidas } | null, carregar: { data } | null } → { salvo, carregado, erros }
  async executar(pedido) {
    if (this.ocupado) return { erros: ['já tem um trabalho de saves andando'] };
    this.ocupado = true;
    this.parar = false;
    this.t0 = performance.now();
    this.passos = [];
    this.onde = null;
    const teste = !!pedido.teste; // só acha as linhas, sem salvar nem carregar
    const res = { salvo: null, carregado: null, erros: [], passos: this.passos, teste };
    this.ps5.prenderJogador?.(true);
    // prazo do trabalho inteiro: estourou, os passos seguintes param (tocar/log dão erro) e quem joga é solto
    const prazo = setTimeout(() => { this.parar = true; res.erros.push('o trabalho passou de 5 min'); }, TRABALHO_MAX_MS);
    try {
      if (!this.leitor) {
        this.log('abrindo o leitor de texto');
        await this.leitorPronto();
      }
      this.log('começando');
      if (pedido.salvar) {
        for (let tentativa = 1; tentativa <= 2 && !res.salvo && !this.parar; tentativa++) {
          try { res.salvo = await this.salvar(pedido.salvar, teste); } catch (err) {
            this.log(`salvar falhou (${tentativa}ª): ${err.message}`);
            if (tentativa === 2) res.erros.push(`salvar: ${err.message}`);
          }
        }
      }
      // carrega mesmo se o salvar falhou: quem chega joga o jogo dele (e no fim não grava a história dos
      // outros no save dele); o progresso de quem saiu desde o último save é o que se perde
      // cliente novo do combo: jogo novo no lugar de carregar
      const novo = !!pedido.carregar?.novo;
      if (pedido.carregar?.data || novo) {
        for (let tentativa = 1; tentativa <= 2 && !res.carregado && !this.parar; tentativa++) {
          try { res.carregado = novo ? await this.novoJogo(teste) : await this.carregar(pedido.carregar, teste); } catch (err) {
            this.log(`${novo ? 'jogo novo' : 'carregar'} falhou (${tentativa}ª): ${err.message}`);
            if (tentativa === 2) res.erros.push(`${novo ? 'jogo novo' : 'carregar'}: ${err.message}`);
          }
        }
      }
      if ((!res.carregado || teste) && !this.parar) await this.fecharMenu().catch(() => {});
    } catch (err) {
      res.erros.push(err.message);
    } finally {
      clearTimeout(prazo);
      if (this.parar && !res.erros.length) res.erros.push('parado pelo dono');
      this.ps5.prenderJogador?.(false);
      this.ocupado = false;
      this.parar = false;
      this.log(res.erros.length ? `terminou com erro: ${res.erros.join('; ')}` : 'pronto');
    }
    return res;
  }
}
