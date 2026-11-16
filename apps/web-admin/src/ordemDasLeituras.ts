/**
 * Ordem das leituras da tela (o `carregar` de Rotas e de Decisões): cada uma
 * relê tudo, e elas podem voltar fora de ordem.
 *
 * Vale a MAIS NOVA QUE DEU CERTO, não a última que saiu. Com "só a última que
 * saiu", o publicar disparava uma leitura lenta e certa, um "Atualizar" logo
 * depois falhava com o Render frio — e a certa era descartada: a montagem
 * continuava mostrando como prontos os pedidos que acabavam de ser publicados.
 * E uma leitura mais VELHA que chega depois da nova continua sem entrar: punha
 * de volta a rota de antes da baixa, com os botões de baixa.
 *
 * O erro só aparece se for da última que saiu: falha de uma leitura antiga,
 * com uma mais nova a caminho, só assustaria.
 */
export interface OrdemDasLeituras {
  /** Marca a saída de uma leitura; devolve a vez dela. */
  sair(): number;
  /** A resposta desta vez pode entrar na tela? (Se sim, passa a ser a aplicada.) */
  aplicar(vez: number): boolean;
  /** A falha desta vez deve aparecer? */
  erroVale(vez: number): boolean;
}

export function criarOrdemDasLeituras(): OrdemDasLeituras {
  let ultimaSaida = 0;
  let ultimaAplicada = 0;
  return {
    sair: () => ++ultimaSaida,
    aplicar(vez) {
      if (vez <= ultimaAplicada) return false;
      ultimaAplicada = vez;
      return true;
    },
    erroVale: (vez) => vez === ultimaSaida,
  };
}
