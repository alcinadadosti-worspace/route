/**
 * Escritas de campo que o servidor RECUSOU quando a rede voltou, e o que dizer
 * ao motorista sobre cada uma.
 *
 * A faixa antiga tinha um texto só — "Uma {oQue} não entrou na rota... o
 * registro ficou guardado e o sistema confere sozinho" — e saía "Uma recibo",
 * "Uma aviso". Pior que a concordância era a promessa: a conferência
 * (`reconciliar` na API) só devolve CONFIRMAÇÕES à rota, a partir do registro
 * de entrega; aviso, chegada e recibo não voltam. E o registro recusado (pedido
 * apagado no escritório) não ficava guardado em lugar nenhum — a faixa sumia
 * sozinha quando a conferência respondia "nada a aplicar", e o motorista nunca
 * sabia que a entrega daquele pedido não tinha registro.
 */

export type TipoDeFalha = 'confirmacao' | 'registro' | 'chegada' | 'recibo' | 'aviso';

export interface FalhaDeSincronizacao {
  rotaId: string;
  tipo: TipoDeFalha;
}

const TEXTOS: Record<TipoDeFalha, string> = {
  confirmacao:
    'Uma confirmação de entrega não entrou na rota: ela mudou no escritório enquanto você ' +
    'estava sem sinal. O sistema tenta devolvê-la à rota pelo registro da entrega quando ' +
    'houver rede — se a parada continuar "a entregar", avise o escritório.',
  registro:
    'O registro de uma entrega foi RECUSADO: o pedido saiu desta rota ou foi apagado no ' +
    'escritório. Ele NÃO ficou guardado — avise o escritório do que aconteceu nessa parada.',
  chegada:
    'O horário de chegada a uma parada não foi gravado: a rota mudou no escritório enquanto ' +
    'você estava sem sinal. A entrega não depende disso.',
  recibo:
    'A marca de "recibo enviado" não foi gravada: a rota mudou no escritório enquanto você ' +
    'estava sem sinal. A mensagem no WhatsApp não é afetada.',
  aviso:
    'A marca de "cliente avisado" não foi gravada: a rota mudou no escritório enquanto você ' +
    'estava sem sinal. A mensagem no WhatsApp não é afetada.',
};

export function textoDaFalha(tipo: TipoDeFalha): string {
  return TEXTOS[tipo];
}

/** Só a confirmação tem como voltar: a API a reaplica a partir do registro de entrega. */
export function pedeReconciliacao(tipo: TipoDeFalha): boolean {
  return tipo === 'confirmacao';
}

/** Acrescenta a falha à faixa sem repetir a mesma frase para a mesma rota. */
export function juntarFalha(
  falhas: FalhaDeSincronizacao[],
  nova: FalhaDeSincronizacao,
): FalhaDeSincronizacao[] {
  return falhas.some((f) => f.rotaId === nova.rotaId && f.tipo === nova.tipo) ? falhas : [...falhas, nova];
}

/**
 * Depois da conferência no servidor: a confirmação só sai da faixa se a
 * conferência APLICOU algo. "Nada a aplicar" quer dizer que não havia registro
 * para devolver — é justamente quando o motorista precisa continuar sabendo.
 */
export function depoisDaReconciliacao(
  falhas: FalhaDeSincronizacao[],
  rotaId: string,
  aplicadas: number,
): FalhaDeSincronizacao[] {
  if (!(aplicadas > 0)) return falhas;
  return falhas.filter((f) => !(f.rotaId === rotaId && f.tipo === 'confirmacao'));
}
