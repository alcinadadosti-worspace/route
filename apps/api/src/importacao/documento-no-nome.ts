/**
 * O campo NOME traz um documento no lugar do nome: e-mail, CPF ou CNPJ (11 ou
 * mais dígitos), ou o próprio CPF da pessoa (`cpf`, quando a fonte o tem — o
 * cadastro tem; a planilha de pedidos não). No cadastro real isso aparece; e o
 * nome vai para a tela do motorista, o PDF da rota e a base de revendedoras.
 *
 * O critério nasceu no leitor do cadastro e é o MESMO em todo lugar que lê
 * nome do ERP: os pedidos da pessoa trazem o mesmo nome do registro dela, e
 * só o cadastro filtrava.
 *
 * Os zeros à esquerda saem dos dois lados: a célula numérica do xlsx perde o
 * zero (01234567890 vira 1234567890), e a comparação falharia por ele.
 */
export function nomeComDocumento(nome: string, cpf?: string | null): boolean {
  const digitosDoNome = nome.replace(/\D/g, '');
  const doc = semZerosAEsquerda((cpf ?? '').replace(/\D/g, ''));
  return nome.includes('@') || digitosDoNome.length >= 11 || (doc !== '' && semZerosAEsquerda(digitosDoNome) === doc);
}

function semZerosAEsquerda(digitos: string): string {
  return digitos.replace(/^0+/, '');
}
