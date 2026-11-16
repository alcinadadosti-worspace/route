/**
 * O endereço que chega (de um documento emitido em `emitidoEm`) pode SUBSTITUIR
 * o do cadastro, que veio de um documento de `enderecoDe`? Só se não for mais
 * velho. Planilhas, romaneios e notas são soltos fora de ordem, e o documento
 * mais velho processado por último fazia o endereço REGREDIR: a rua antiga
 * voltava ao cadastro, a busca paga ia para o lugar antigo e, com o cliente já
 * tendo ponto, a revisão aberta mostrava antes e depois iguais.
 *
 * Compara o INSTANTE (as datas carregam fuso), não o texto. Data que chega
 * vazia ou ilegível não substitui: sem saber de quando é, não há como saber se
 * é mais nova. Sem data guardada, qualquer uma vale.
 */
export function enderecoEhMaisNovo(emitidoEm: string | null | undefined, enderecoDe: string | null | undefined): boolean {
  if (!enderecoDe) return true;
  const chega = Date.parse(emitidoEm ?? '');
  if (Number.isNaN(chega)) return false;
  const guardado = Date.parse(enderecoDe);
  if (Number.isNaN(guardado)) return true;
  return chega >= guardado;
}
