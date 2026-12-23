/**
 * Depois de uma entrega, o app pede a foto da FACHADA para o dossiê da
 * cliente? É a foto que fica no cliente (`fotoReferenciaPath`) e que o próximo
 * motorista vê ao chegar — a do comprovante, opcional, morria no registro da
 * entrega e quase ninguém tirava (0 de 70 no primeiro dia, 22/12/2026).
 *
 * Só pede quando ele está NA PORTA DELA: disse "sim" à marcação do local, ou
 * o local já era confirmado e ele chegou lá. "Não estou na porta" (deixei com
 * a vizinha, confirmei do caminhão) fotografaria a casa errada — e a casa
 * errada no dossiê é pior que nenhuma. Quem já tem foto não é perguntado de
 * novo a cada entrega; trocar continua no dossiê.
 */
export function pedirFotoDaFachada(e: {
  entregue: boolean;
  naPortaDela: boolean;
  entregaEmOutroLocal: boolean;
  jaTemFoto: boolean;
}): boolean {
  return e.entregue && e.naPortaDela && !e.entregaEmOutroLocal && !e.jaTemFoto;
}
