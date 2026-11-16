import type { Rota } from '@rota/shared';

/**
 * A rota que o servidor vai gravar, com a `versaoPainel` avançada quando a
 * escrita mexe no que o app do motorista também escreve.
 *
 * O app grava o array de paradas INTEIRO, montado do cache do celular, e a
 * fila offline do Firestore só o entrega ao voltar o sinal. Uma confirmação
 * feita sem sinal ANTES de uma baixa no painel chegava DEPOIS dela e regravava
 * as paradas de antes — a baixa sumia, com os pedidos já movidos. As rules
 * recusam a escrita do app que mude este número (ele não está entre os campos
 * que o app pode tocar), e o app manda o valor que viu: escrita montada antes
 * da mudança do servidor chega com o valor velho e é recusada inteira. O
 * registro de entrega, que vai à parte, continua aceito, e a reconciliação o
 * devolve à rota se a parada ainda estiver em aberto.
 *
 * Só conta mudança nos campos do app (paradas, exceções, status, conclusão):
 * trocar a observação do PDF não pode derrubar as confirmações em trânsito.
 */
export function comVersaoDoPainel(antes: Rota, depois: Rota): Rota {
  const mudou =
    JSON.stringify(antes.paradas) !== JSON.stringify(depois.paradas) ||
    JSON.stringify(antes.excecoes ?? null) !== JSON.stringify(depois.excecoes ?? null) ||
    antes.status !== depois.status ||
    (antes.concluidaEm ?? null) !== (depois.concluidaEm ?? null);
  if (!mudou) return depois;
  return { ...depois, versaoPainel: (antes.versaoPainel ?? 0) + 1 };
}
