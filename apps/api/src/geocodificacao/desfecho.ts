import { chaveDePonto, type EnderecoFiscal, type GeoPonto } from '@rota/shared';
import { FalhaDeGeocodificacao, type Geocodificador, type ResultadoGeocodificacao } from './google.js';

/**
 * O que uma busca de endereço DECIDE — uma regra só para a importação do XML,
 * o "refazer ponto" e a localização em lotes. Separar os três desfechos é o que
 * importa:
 *
 * - `ponto`: serve de partida (preciso, ou aproximado no município certo);
 * - `sem-resultado`: DEFINITIVO para este endereço — guarda-se a marca e não se
 *   paga a mesma busca outra vez;
 * - `falha`: a Google não respondeu agora — NADA se guarda. Gravar a marca aqui
 *   foi o defeito: um timeout virava "endereço inexistente" para sempre.
 */
export type DesfechoDaBusca =
  | { tipo: 'ponto'; coordenada: GeoPonto; precisa: boolean }
  | { tipo: 'sem-resultado' }
  | { tipo: 'falha'; pararLote: boolean; motivo: string };

/**
 * `pontoDescartado`: o ponto que o Admin Estoque jogou fora ("refazer ponto",
 * "remapear"). A mesma busca do mesmo endereço devolve o mesmo ponto, e ele
 * voltava gravado como exato — o ↺ não fazia nada além de pagar a busca. Para
 * este endereço, a busca não tem resposta melhor: é "sem resultado", e o
 * destino vai para o mapeamento em campo.
 */
export function desfechoDoResultado(
  resultado: ResultadoGeocodificacao | null,
  pontoDescartado: GeoPonto | null | undefined,
): DesfechoDaBusca {
  // Fora do município é ponto errado com cara de certo: tão sem resposta quanto nada.
  if (!resultado || !(resultado.precisa || resultado.municipioConfere)) return { tipo: 'sem-resultado' };
  if (pontoDescartado && chaveDePonto(resultado.coordenada) === chaveDePonto(pontoDescartado)) {
    return { tipo: 'sem-resultado' };
  }
  return { tipo: 'ponto', coordenada: resultado.coordenada, precisa: resultado.precisa };
}

/**
 * Exceção da busca: sempre passageira; só a recusa da Google para o lote.
 *
 * `motivo` vai para a tela: sem ele, a Google recusando tudo (cobrança
 * desligada) aparecia como "localização concluída, 0 endereços". Só a
 * mensagem da nossa `FalhaDeGeocodificacao` (status da Google) sai como veio;
 * erro de outra origem vira um texto fixo — a mensagem crua de rede ou de
 * biblioteca não diz nada a quem opera, e não se sabe o que ela carrega.
 */
export function desfechoDaFalha(erro: unknown): DesfechoDaBusca {
  if (erro instanceof FalhaDeGeocodificacao) return { tipo: 'falha', pararLote: erro.pararLote, motivo: erro.message };
  return { tipo: 'falha', pararLote: false, motivo: 'A Google não respondeu a busca de endereço (rede ou tempo esgotado)' };
}

/** A busca, sem nunca lançar: quem chama decide pelo desfecho. */
export async function buscarPonto(
  geocodificador: Geocodificador,
  endereco: EnderecoFiscal,
  pontoDescartado: GeoPonto | null | undefined,
): Promise<DesfechoDaBusca> {
  try {
    return desfechoDoResultado(await geocodificador.geocodificar(endereco), pontoDescartado);
  } catch (erro) {
    return desfechoDaFalha(erro);
  }
}
