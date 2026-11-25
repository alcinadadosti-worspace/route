import { distanciaEmMetros } from './geo.js';
import { chaveDeMunicipio } from './endereco.js';
import type { Cliente, GeoPonto, ResultadoEntrega, StatusMapeamento } from './tipos.js';

/**
 * O motorista ensina ao app onde cada cliente mora.
 *
 * O endereço do romaneio pode estar desatualizado — a revendedora mudou e o
 * ERP não soube. O ponto que a busca acha para ele parece certo (é uma rua de
 * verdade), a rota é otimizada nele, e no mundo real a cliente mora a
 * quilômetros dali. Quem sabe onde ela mora é o motorista. Por isso só vale
 * como verdade o local CONFIRMADO em campo (`mapeado`); o resto — achado pelo
 * endereço (`geocodificado`), centro do povoado (`aproximado`) ou nada — é
 * provisório: serve para ordenar a rota, não para acreditar.
 *
 * A confirmação mais barata é a própria entrega: o motorista está na porta,
 * com a pessoa na frente, e o GPS do aparelho diz onde é. Este arquivo decide
 * QUANDO essa posição vira o local da cliente — e quando não pode virar.
 */

/**
 * ONDE é a parada: o local da cliente (o confirmado em campo, ou o achado
 * depois da publicação) manda sobre o ponto congelado na publicação; a entrega
 * no local escolhido pelo escritório (8.4) é ESSE ponto. A navegação já usava
 * esta ordem, mas a lista ("Mais perto de mim") e o mapa usavam o da
 * publicação: com o local confirmado noutra rota do dia, a cliente na frente
 * dele aparecia a 2 km, e outra era a "PRÓXIMA".
 */
export function pontoDaParada<P extends GeoPonto | null>(
  parada: { coordenada: P; entregaEmOutroLocal?: boolean },
  cliente: Pick<Cliente, 'coordenada'> | null | undefined,
): GeoPonto | P {
  if (parada.entregaEmOutroLocal) return parada.coordenada;
  return cliente?.coordenada ?? parada.coordenada;
}

/** Local que o motorista confirmou em campo — o único que é verdade. */
export function localConfirmado(status: StatusMapeamento | null | undefined): boolean {
  return status === 'mapeado';
}

/**
 * A parada ainda pede que o motorista confirme o local na porta? Com o doc do
 * cliente no aparelho (o normal), vale o status dele — reflete a confirmação
 * de agora há pouco, deste ou de outro motorista. Sem o doc, cai na flag da
 * rota publicada, que só sabe do aproximado/sem ponto.
 */
export function paradaPrecisaConfirmarLocal(
  precisaMapearDaParada: boolean | undefined,
  statusDoCliente: StatusMapeamento | null | undefined,
): boolean {
  if (statusDoCliente) return !localConfirmado(statusDoCliente);
  return precisaMapearDaParada ?? false;
}

/**
 * Acima disto, o local confirmado e o ponto do endereço são LUGARES
 * diferentes, não a mesma casa vista por dois instrumentos. A busca põe o pin
 * no meio da rua ou do lote; o portão da casa fica a dezenas de metros dele.
 * Trezentos metros já é outra quadra — com o mesmo endereço, é endereço velho.
 */
export const LIMIAR_ENDERECO_DESATUALIZADO_M = 300;

/**
 * Janela em que duas clientes DIFERENTES confirmadas no mesmo ponto levantam
 * suspeita. O sinal que se procura é o motorista que confirma várias de uma
 * vez, do caminhão, no fim do dia — e grava a mesma esquina como casa de
 * todas. Mesma casa (mãe e filha revendedoras) e vizinha de porta também dão
 * esse sinal: por isso a regra PERGUNTA, não decide.
 */
export const JANELA_MESMO_PONTO_MS = 3 * 60_000;
export const RAIO_MESMO_PONTO_M = 25;

/**
 * Leitura de GPS velha não é "aqui": o motorista andou. A janela cobre o tempo
 * do comprovante (digitar o nome, tirar a foto) com folga.
 */
export const IDADE_MAXIMA_LEITURA_LOCAL_MS = 2 * 60_000;

export interface LeituraDoLocal {
  lat: number;
  lng: number;
  precisaoM: number;
  /** Epoch ms da leitura. */
  t: number;
}

/** A última cliente cujo local foi marcado neste aparelho. */
export interface UltimaMarcacao {
  clienteId: string;
  nome: string;
  ponto: GeoPonto;
  emMs: number;
}

export type MotivoSemMarcacao =
  | 'nao-entregue'
  | 'outro-local'
  | 'sem-cliente'
  | 'ja-confirmado'
  | 'motorista-recusou'
  | 'sem-gps'
  | 'gps-impreciso';

export type DecisaoDoLocal =
  | {
      acao: 'marcar';
      ponto: GeoPonto;
      /** O ponto do endereço que a confirmação substitui — só o PRECISO. */
      pontoDoEndereco: GeoPonto | null;
      /** Distância entre o local confirmado e o ponto do endereço. */
      distanciaDoEnderecoM: number | null;
    }
  | {
      /** Mesmo ponto da cliente anterior, há pouco: a mesma casa ou o caminhão? */
      acao: 'perguntar';
      ponto: GeoPonto;
      pontoDoEndereco: GeoPonto | null;
      distanciaDoEnderecoM: number | null;
      outraCliente: string;
    }
  | {
      /** Local já confirmado, e esta entrega aconteceu longe dele. */
      acao: 'divergente';
      distanciaM: number;
    }
  | { acao: 'nada'; motivo: MotivoSemMarcacao };

/**
 * A entrega que acabou de ser confirmada vira o local da cliente?
 *
 * Só ENTREGUE marca: é o único resultado que prova o motorista na porta com a
 * pessoa. "Ausente" se registra do portão fechado ou do carro; "não
 * localizado" é, por definição, não ter achado a casa.
 *
 * Nunca marca com GPS ruim: um pin errado fica gravado para sempre e passa a
 * mentir para toda rota futura, de qualquer motorista. Sem leitura boa, a
 * entrega segue normal e a cliente continua "a confirmar" para a próxima.
 *
 * Local já confirmado NÃO é sobrescrito: entregar longe dele pode ser mudança
 * de endereço, mas também pode ser a cliente que veio buscar na esquina. Isso
 * vira `divergente` — quem chama avisa, e não decide sozinho.
 */
export function decidirLocalDaEntrega(e: {
  resultado: ResultadoEntrega;
  clienteId: string;
  /** A parada é num local escolhido pelo escritório para este pedido (8.4). */
  entregaEmOutroLocal: boolean;
  /** O motorista deixou marcado "estou na porta" no comprovante. */
  marcarLocal: boolean;
  cliente: Pick<Cliente, 'statusMapeamento' | 'coordenada'> | null;
  leitura: LeituraDoLocal | null;
  agoraMs: number;
  /** Teto de precisão para gravar pin (o mesmo da trilha: `precisaoMaximaM`). */
  precisaoMaximaM: number;
  ultimaMarcacao: UltimaMarcacao | null;
}): DecisaoDoLocal {
  if (e.resultado !== 'entregue') return { acao: 'nada', motivo: 'nao-entregue' };
  if (e.entregaEmOutroLocal) return { acao: 'nada', motivo: 'outro-local' };
  // Sem o doc do cliente não se sabe se o local já foi confirmado — gravar às
  // cegas poderia sobrescrever o pin de outro motorista.
  if (!e.cliente) return { acao: 'nada', motivo: 'sem-cliente' };

  const leitura = leituraUtil(e.leitura, e.agoraMs);
  const boa = leitura && leitura.precisaoM <= e.precisaoMaximaM ? leitura : null;

  if (localConfirmado(e.cliente.statusMapeamento)) {
    if (boa && e.cliente.coordenada) {
      const distanciaM = distanciaEmMetros(boa, e.cliente.coordenada);
      if (distanciaM > LIMIAR_ENDERECO_DESATUALIZADO_M) return { acao: 'divergente', distanciaM };
    }
    return { acao: 'nada', motivo: 'ja-confirmado' };
  }

  if (!e.marcarLocal) return { acao: 'nada', motivo: 'motorista-recusou' };
  if (!leitura) return { acao: 'nada', motivo: 'sem-gps' };
  if (!boa) return { acao: 'nada', motivo: 'gps-impreciso' };

  const ponto: GeoPonto = { lat: boa.lat, lng: boa.lng };
  const pontoDoEndereco = pontoDoEnderecoAntes(e.cliente);
  const distanciaDoEnderecoM = pontoDoEndereco ? distanciaEmMetros(ponto, pontoDoEndereco) : null;

  const u = e.ultimaMarcacao;
  if (
    u &&
    u.clienteId !== e.clienteId &&
    e.agoraMs - u.emMs >= 0 &&
    e.agoraMs - u.emMs <= JANELA_MESMO_PONTO_MS &&
    distanciaEmMetros(u.ponto, ponto) <= RAIO_MESMO_PONTO_M
  ) {
    return { acao: 'perguntar', ponto, pontoDoEndereco, distanciaDoEnderecoM, outraCliente: u.nome };
  }
  return { acao: 'marcar', ponto, pontoDoEndereco, distanciaDoEnderecoM };
}

/**
 * O ponto que a busca pelo ENDEREÇO dava, guardado ao confirmar o local — só o
 * preciso. O aproximado é o centro do povoado: longe dele não diz nada sobre o
 * endereço estar velho.
 */
export function pontoDoEnderecoAntes(
  cliente: Pick<Cliente, 'statusMapeamento' | 'coordenada'> | null | undefined,
): GeoPonto | null {
  if (!cliente || cliente.statusMapeamento !== 'geocodificado' || !cliente.coordenada) return null;
  return { lat: cliente.coordenada.lat, lng: cliente.coordenada.lng };
}

/** Leitura com números de verdade e recente; senão, null. */
function leituraUtil(l: LeituraDoLocal | null, agoraMs: number): LeituraDoLocal | null {
  if (!l) return null;
  if (![l.lat, l.lng, l.precisaoM, l.t].every(Number.isFinite)) return null;
  if (Math.abs(l.lat) > 90 || Math.abs(l.lng) > 180) return null;
  const idade = agoraMs - l.t;
  // Relógio para trás também invalida: leitura "do futuro" não é prova de nada.
  if (idade < -5_000 || idade > IDADE_MAXIMA_LEITURA_LOCAL_MS) return null;
  return l;
}

/**
 * Qual leitura de GPS vale como "aqui" na hora de marcar o local: a MAIS
 * RECENTE que cabe no teto de precisão — não a mais precisa.
 *
 * Escolher a mais precisa foi o primeiro desenho, e errava nos dois sentidos:
 * o comprovante aberto ainda no caminhão pegava ±4 m a céu aberto, e na porta,
 * embaixo do alpendre, o GPS dá ±15 m — o pin ia para a rua de trás, às vezes
 * a centenas de metros; e com o comprovante aberto por mais de 2 min a melhor
 * leitura envelhecia, era descartada, e a leitura boa de agora já tinha sido
 * jogada fora por ser menos precisa ("GPS fraco" com GPS bom).
 *
 * Nenhuma dentro do teto → a mais recente válida, para quem decide dizer
 * "GPS impreciso" em vez de "sem GPS".
 *
 * A leitura no teto que uma leitura MAIS NOVA desmente também não vale: o
 * comprovante aberto no caminhão (±4 m), ele sobe 150 m a pé e confirma
 * embaixo do alpendre (±30 m, fora do teto) — "a mais recente no teto" era a
 * do caminhão, e o local da cliente ia para 150 m abaixo, com duas leituras
 * novas dizendo que ele não estava lá. Desmente quem está mais longe dela do
 * que as duas precisões somadas; leitura de rede (centenas de metros) não
 * desmente nada.
 */
export function leituraParaOLocal<L extends LeituraDoLocal>(
  candidatas: Array<L | null | undefined>,
  agoraMs: number,
  precisaoMaximaM: number,
): L | null {
  const validas = candidatas
    .filter((l): l is L => !!l && leituraUtil(l, agoraMs) !== null)
    .sort((a, b) => b.t - a.t);
  const desmentida = (l: L) =>
    validas.some(
      (n) =>
        n.t > l.t &&
        n.precisaoM <= 4 * precisaoMaximaM &&
        distanciaEmMetros(l, n) > l.precisaoM + n.precisaoM,
    );
  return validas.find((l) => l.precisaoM <= precisaoMaximaM && !desmentida(l)) ?? validas[0] ?? null;
}

/**
 * Distância entre o local confirmado e o ponto que o endereço dava, quando ela
 * diz que o ENDEREÇO está velho; null quando não há o que conferir.
 */
export function enderecoDesatualizadoM(
  cliente: Pick<Cliente, 'statusMapeamento' | 'coordenada' | 'pontoDoEndereco'>,
): number | null {
  if (!localConfirmado(cliente.statusMapeamento)) return null;
  if (!cliente.coordenada || !cliente.pontoDoEndereco) return null;
  const d = distanciaEmMetros(cliente.coordenada, cliente.pontoDoEndereco);
  return d > LIMIAR_ENDERECO_DESATUALIZADO_M ? d : null;
}

/**
 * O endereço do cadastro mudou (aba Decisões) para uma cliente cujo local o
 * motorista JÁ confirmou: o ponto atual é a casa onde ela recebeu, e
 * "refazer o ponto" o jogaria fora. Avisa sempre que o local é confirmado —
 * não só enquanto existe a pista do endereço velho: o "Já corrigi" da aba
 * Clientes apaga a pista e o aviso sumia justo quando o escritório, tendo
 * corrigido o ERP, chegava aqui. A distância só aparece quando há a pista.
 */
export function avisoDeLocalConfirmado(
  cliente: Pick<Cliente, 'statusMapeamento' | 'coordenada' | 'pontoDoEndereco'>,
): { distanciaM: number | null } | null {
  if (!localConfirmado(cliente.statusMapeamento) || !cliente.coordenada) return null;
  return { distanciaM: enderecoDesatualizadoM(cliente) };
}

/** Clientes cujo endereço o motorista descobriu desatualizado — o mais recente primeiro. */
export function clientesComEnderecoDesatualizado<
  C extends Pick<Cliente, 'statusMapeamento' | 'coordenada' | 'pontoDoEndereco' | 'mapeadoEm'>,
>(clientes: C[]): Array<C & { distanciaM: number }> {
  const saida: Array<C & { distanciaM: number }> = [];
  for (const c of clientes) {
    const d = enderecoDesatualizadoM(c);
    if (d != null) saida.push({ ...c, distanciaM: d });
  }
  return saida.sort((a, b) => (b.mapeadoEm ?? '').localeCompare(a.mapeadoEm ?? ''));
}

export interface ProgressoDaCidade {
  cidade: string;
  /** Clientes que já estiveram numa rota publicada. */
  total: number;
  confirmados: number;
}

/**
 * Quanto da base JÁ ENTREGUE tem local confirmado, por cidade. O denominador
 * é quem já esteve numa rota (`visivelPara`), não a base inteira: metade dos
 * clientes só retira no CD e nunca vai ser visitada — contá-los faria a conta
 * nunca chegar a 100% e esconderia o que falta de verdade.
 */
export function progressoDoMapeamento(
  clientes: Array<Pick<Cliente, 'statusMapeamento' | 'enderecoFiscal' | 'visivelPara'>>,
): { total: number; confirmados: number; cidades: ProgressoDaCidade[] } {
  const porCidade = new Map<string, ProgressoDaCidade>();
  let total = 0;
  let confirmados = 0;
  for (const c of clientes) {
    if (!c.visivelPara || Object.keys(c.visivelPara).length === 0) continue;
    const nome = (c.enderecoFiscal?.municipio || '—').trim().toUpperCase();
    const chave = chaveDeMunicipio(nome) || '—';
    const linha = porCidade.get(chave) ?? { cidade: nome, total: 0, confirmados: 0 };
    linha.total += 1;
    total += 1;
    if (localConfirmado(c.statusMapeamento)) {
      linha.confirmados += 1;
      confirmados += 1;
    }
    porCidade.set(chave, linha);
  }
  // Primeiro onde falta mais: é a lista do que fazer, não um placar.
  const cidades = [...porCidade.values()].sort(
    (a, b) => b.total - b.confirmados - (a.total - a.confirmados) || a.cidade.localeCompare(b.cidade),
  );
  return { total, confirmados, cidades };
}

/** Rota própria (o motorista escolhe a ordem) ou automatizada (a do app). */
export type ModoDaRota = 'propria' | 'automatizada';

/**
 * A partir de que fração de locais confirmados a rota automatizada passa a
 * valer a pena: abaixo disso, a ordem do app parte de pontos que ninguém
 * conferiu, e "mais perto de mim" aponta para endereço velho.
 */
export const FRACAO_PARA_AUTOMATIZADA = 0.8;

/**
 * O modo com que a rota ABRE quando o motorista ainda não escolheu. É só o
 * ponto de partida — a escolha dele é guardada e manda; nada troca de modo
 * sozinho no meio do trabalho.
 */
export function modoSugerido(confirmados: number, total: number): ModoDaRota {
  return total > 0 && confirmados / total >= FRACAO_PARA_AUTOMATIZADA ? 'automatizada' : 'propria';
}
