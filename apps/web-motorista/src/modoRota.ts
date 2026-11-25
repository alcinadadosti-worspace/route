import { diaEmAlagoas, normalizar, type ModoDaRota, type UltimaMarcacao } from '@rota/shared';

/**
 * Rota PRÓPRIA ou AUTOMATIZADA — a escolha do motorista, por rota.
 *
 * Na própria ele sai entregando na ordem que conhece; na porta procura a
 * cliente pelo nome, pelo número do pedido ou pela rua, confirma a entrega, e
 * o app aprende onde ela mora. Na automatizada o app faz o que faz de melhor:
 * otimiza, navega, ordena pelo mais perto. A automatizada só presta quando os
 * locais já foram confirmados — com endereço velho, "mais perto" é mentira.
 */

const CHAVE = (rotaId: string) => `rota:modo:${rotaId}`;

/**
 * A escolha guardada neste aparelho; null se nunca escolheu. O armazenamento
 * pode não existir (navegação privada, dados limpos) — aí é como nunca ter
 * escolhido, e a tela abre no modo sugerido.
 */
export function lerModo(rotaId: string): ModoDaRota | null {
  try {
    const valor = localStorage.getItem(CHAVE(rotaId));
    return valor === 'propria' || valor === 'automatizada' ? valor : null;
  } catch {
    return null;
  }
}

export function gravarModo(rotaId: string, modo: ModoDaRota): void {
  try {
    localStorage.setItem(CHAVE(rotaId), modo);
  } catch {
    // Sem armazenamento a escolha vale enquanto o app estiver aberto.
  }
}

const CHAVE_ESCOLHIDA = 'rota:escolhida';

/**
 * A rota (e a aba) que ele abriu à mão. Na memória só, ela morria com a página
 * — o Android mata o PWA no WhatsApp do recibo — e na volta a tela abria em
 * OUTRA rota do dia (a publicada por último), no meio do trabalho.
 *
 * Só no MESMO dia: a escolha de ontem abria, de manhã, a rota de ontem já
 * concluída (aba Fechadas) no lugar da de hoje.
 */
export function lerRotaEscolhida(hoje: string = diaEmAlagoas()): { id: string | null; aba: 'abertas' | 'fechadas' } {
  try {
    const m = JSON.parse(localStorage.getItem(CHAVE_ESCOLHIDA) ?? 'null') as {
      id?: unknown;
      aba?: unknown;
      dia?: unknown;
    } | null;
    if (!m || m.dia !== hoje) return { id: null, aba: 'abertas' };
    return {
      id: typeof m.id === 'string' ? m.id : null,
      aba: m.aba === 'fechadas' ? 'fechadas' : 'abertas',
    };
  } catch {
    return { id: null, aba: 'abertas' };
  }
}

export function gravarRotaEscolhida(id: string | null, aba: 'abertas' | 'fechadas', hoje: string = diaEmAlagoas()): void {
  try {
    localStorage.setItem(CHAVE_ESCOLHIDA, JSON.stringify({ id, aba, dia: hoje }));
  } catch {
    // Sem armazenamento a escolha vale enquanto o app estiver aberto.
  }
}

const CHAVE_MARCACAO = 'local:ultimaMarcacao';

/**
 * A última cliente cujo local foi marcado NESTE aparelho — é por ela que a
 * entrega seguinte pergunta "mesma casa?" (`decidirLocalDaEntrega`). Guardada
 * fora da memória: o Android mata o PWA ao abrir o WhatsApp do recibo, e na
 * volta a segunda cliente confirmada do caminhão era marcada no mesmo ponto
 * sem pergunta nenhuma. Valor velho é inofensivo: a janela é de 3 min.
 */
export function lerUltimaMarcacao(): UltimaMarcacao | null {
  try {
    const bruto = localStorage.getItem(CHAVE_MARCACAO);
    if (!bruto) return null;
    const m = JSON.parse(bruto) as Partial<UltimaMarcacao> | null;
    if (
      !m ||
      typeof m.clienteId !== 'string' ||
      typeof m.nome !== 'string' ||
      typeof m.emMs !== 'number' ||
      typeof m.ponto?.lat !== 'number' ||
      typeof m.ponto?.lng !== 'number'
    ) {
      return null;
    }
    return { clienteId: m.clienteId, nome: m.nome, ponto: { lat: m.ponto.lat, lng: m.ponto.lng }, emMs: m.emMs };
  } catch {
    return null;
  }
}

export function gravarUltimaMarcacao(m: UltimaMarcacao): void {
  try {
    localStorage.setItem(CHAVE_MARCACAO, JSON.stringify(m));
  } catch {
    // Sem armazenamento, vale o que a tela ainda tem na memória.
  }
}

/** A mais nova das duas — a do aparelho pode ter ficado para trás se ele recusou gravar. */
export function maisRecente(a: UltimaMarcacao | null, b: UltimaMarcacao | null): UltimaMarcacao | null {
  if (!a) return b;
  if (!b) return a;
  return a.emMs >= b.emMs ? a : b;
}

export interface ParadaBuscavel {
  cliente: string;
  endereco: string;
  /** Número impresso no PDF (PARADA 07 / E2). */
  rotulo: string;
  numeroPedido?: string | null;
  numeroNota?: number;
}

/**
 * Busca da porta: o motorista digita o que tem na mão — um pedaço do nome
 * ("socorro"), o número do pedido que está na caixa, o número da parada do
 * papel, ou a rua. Sem acento, sem caixa; cada palavra digitada tem de
 * aparecer em algum lugar ("maria igaci" acha a Maria de Igaci, não toda Maria).
 */
export function buscarParadas<P extends ParadaBuscavel>(paradas: P[], termo: string): P[] {
  const palavras = normalizar(termo).split(' ').filter(Boolean);
  if (palavras.length === 0) return paradas;
  return paradas.filter((p) => {
    const texto = normalizar(
      [p.cliente, p.endereco, p.rotulo, p.numeroPedido ?? '', p.numeroNota != null ? String(p.numeroNota) : ''].join(
        ' ',
      ),
    );
    // Número curto é o da PARADA, e casa inteiro, sem os zeros do papel: "7"
    // acha "PARADA 07" e não todo pedido com um 7 no meio. Número comprido é
    // pedido ou nota, e vale o pedaço — o motorista lê os últimos dígitos da caixa.
    const numeros = texto.match(/\d+/g)?.map(semZeros) ?? [];
    return palavras.every((w) => {
      if (!/^\d+$/.test(w)) return texto.includes(w);
      return w.length <= 3 ? numeros.includes(semZeros(w)) : texto.includes(w);
    });
  });
}

function semZeros(n: string): string {
  return n.replace(/^0+(?=\d)/, '');
}
