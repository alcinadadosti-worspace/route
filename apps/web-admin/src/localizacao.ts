/**
 * O laço do "Localizar endereços": soma lote a lote e decide se continua.
 *
 * O servidor devolve a fila em lotes, e o painel diz onde a próxima chamada
 * começa (`pular`). Ficam na fila, sem ponto, dois tipos de cliente: os que a
 * busca não acha (`semResultado`, marcados, não se paga de novo) e os que
 * ficaram sem resposta da Google nesta tentativa (`falhas`, sem marca, para o
 * próximo clique). Saltar só os primeiros desalinhava o cursor quando os dois
 * vinham intercalados: metade das falhas nunca era tentada de novo, a tela
 * dizia "150 a busca não achou" quando eram 100, e o último lote respondia
 * "0 restantes" com 150 clientes ainda sem ponto.
 */
import { numeroPtBr } from './formatos';

export interface RespostaDoLote {
  restantes: number;
  processados: number;
  geocodificados: number;
  aproximados: number;
  semResultado: number;
  /** Ausente na API anterior a este contrato: conta como zero. */
  falhas?: number;
  falha?: { motivo: string; parouLote: boolean };
}

export interface AndamentoDaLocalizacao {
  feitos: number;
  semResultado: number;
  falhas: number;
  /** Onde a próxima chamada começa. */
  pular: number;
  restantes: number;
  /** O que a Google disse da última falha, para a tela. */
  motivoDaFalha: string | null;
  /** A Google RECUSOU (cota, chave, cobrança): não adianta seguir. */
  googleRecusou: boolean;
}

export const ANDAMENTO_INICIAL: AndamentoDaLocalizacao = {
  feitos: 0,
  semResultado: 0,
  falhas: 0,
  pular: 0,
  restantes: 0,
  motivoDaFalha: null,
  googleRecusou: false,
};

export function somarLote(
  a: AndamentoDaLocalizacao,
  r: RespostaDoLote,
): { andamento: AndamentoDaLocalizacao; continuar: boolean } {
  const falhas = r.falhas ?? 0;
  const andamento: AndamentoDaLocalizacao = {
    feitos: a.feitos + r.geocodificados + r.aproximados,
    semResultado: a.semResultado + r.semResultado,
    falhas: a.falhas + falhas,
    pular: a.pular + r.semResultado + falhas,
    restantes: r.restantes,
    motivoDaFalha: r.falha?.motivo ?? a.motivoDaFalha,
    googleRecusou: a.googleRecusou || Boolean(r.falha?.parouLote),
  };
  // Nada resolvido no lote também para: é a Google fora do ar, e cada volta
  // seria dinheiro gasto contra ela.
  const continuar = !andamento.googleRecusou && r.restantes > 0 && r.processados > 0;
  return { andamento, continuar };
}

/** A frase do fim — sucesso só quando de fato não houve falha. */
/**
 * O botão "Localizar endereços" e a frase debaixo dele, conforme a fila.
 *
 * Fila VAZIA (os pedidos já chegaram com ponto: GPS do cadastro, busca de
 * antes) é o caso comum depois de importar romaneio de clientes conhecidas — e
 * a tela mandava "Localize os endereços" com o botão desligado: o Admin
 * clicava e nada acontecia. Agora o botão diz que não há o que localizar.
 * Sem afirmar que todos têm ponto: a fila não conta quem a busca já tentou e
 * não achou — esses seguem sem ponto, como exceção da cidade.
 *
 * Fila DESCONHECIDA (a contagem não veio — API acordando, rede) não desliga:
 * clicar busca do mesmo jeito, e o servidor responde o que houver.
 */
export function botaoDoLocalizar(
  naFila: number | null,
): { habilitado: boolean; rotulo: string; dica: string } {
  if (naFila === 0) {
    return {
      habilitado: false,
      rotulo: '✔ Nenhum endereço esperando a busca',
      dica:
        'Nada a localizar: os endereços já passaram pela busca (o que ela não achou vai como exceção da ' +
        'cidade). Monte a rota na aba Rotas — o motorista confirma o local certo de cada cliente na entrega.',
    };
  }
  return {
    habilitado: true,
    rotulo: `📍 Localizar endereços no mapa${naFila ? ` (${numeroPtBr(naFila)} sem ponto)` : ''}`,
    dica:
      'A rota tem mais romaneios, ou um pedido que a folha em PDF não trouxe? Adicione com o ＋. ' +
      'Mandou todos? Localize os endereços — depois a rota se monta na aba Rotas.',
  };
}

export function resumoDaLocalizacao(a: AndamentoDaLocalizacao): { tipo: 'sucesso' | 'erro'; texto: string } {
  if (a.googleRecusou) {
    return {
      tipo: 'erro',
      texto:
        `A Google recusou a busca de endereços (${a.motivoDaFalha ?? 'sem motivo'}). ` +
        `${a.feitos > 0 ? `${numeroPtBr(a.feitos)} endereço(s) ganharam ponto antes disso; ` : ''}` +
        'os outros não foram procurados e continuam na fila — confira a chave e a cobrança da Google e tente de novo.',
    };
  }
  // Clicou com a contagem desconhecida e a fila estava vazia: dizer "0
  // endereço(s) ganharam ponto" parecia falha.
  if (a.feitos === 0 && a.semResultado === 0 && a.falhas === 0) {
    return { tipo: 'sucesso', texto: 'Nenhum endereço sem ponto — nada a localizar. Monte a rota na aba Rotas.' };
  }
  const partes = [`${numeroPtBr(a.feitos)} endereço(s) ganharam ponto`];
  if (a.semResultado > 0) {
    partes.push(`${numeroPtBr(a.semResultado)} a busca não achou (vão como exceção da cidade, ou se mapeiam em campo)`);
  }
  if (a.falhas > 0) {
    return {
      tipo: 'erro',
      texto:
        `Localização incompleta: ${partes.join(' · ')} · ${numeroPtBr(a.falhas)} ficaram sem resposta da Google` +
        `${a.motivoDaFalha ? ` (${a.motivoDaFalha})` : ''} — clique em Localizar de novo para tentar esses.`,
    };
  }
  return { tipo: 'sucesso', texto: `Localização concluída: ${partes.join(' · ')}. Monte a rota na aba Rotas.` };
}
