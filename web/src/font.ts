/**
 * The 95 printable characters of the X11 font "6x10" (Misc Fixed), which its makers put in the public domain
 * ("Public domain terminal emulator font. Share and enjoy."). Five dots wide and nine high, from space to "~".
 * Nine digits for each character, one for each row from the top; in base 32, a digit is the row's five dots.
 */
const ROWS =
  '000000000444440400aaa000000aavavaa004eke5e4009la4ali008kk8lid004440000002488842008422248000havah000044v44000' +
  '000006480000v00000000004e4011248gg004ahhha4004ck444v00eh168gv00v1261he0026aiv2200vgmp1he0068gmphe00v12248800' +
  'ehhehhe00ehjd12c0004e404e4004e40648012484210000v0v0000842124800eh2440400ehjlmge004ahhvhh00u99e99u00ehggghe00' +
  'u99999u00vgguggv00vgguggg00ehggjhe00hhhvhhh00e44444e0072222ic00hikokih00ggggggv00hhrlhhh00hhpljhh00ehhhhhe00' +
  'uhhuggg00ehhhhle10uhhukih00ehge1he00v44444400hhhhhhe00hhhaaa400hhhllrh00hha4ahh00hha444400v1248gv00e88888e00' +
  'gg8421100e22222e004ah0000000000000v020000000000e1fhf00ggmphpm0000ehghe0011djhjd0000ehvge00698u8880000fhhf1he' +
  'ggmphhh0040c444e00103111996gghisih00c44444e0000qlllh0000mphhh0000ehhhe0000mphpmgg00djhjd1100mpggg0000ege1u00' +
  '88u88960000hhhjd0000hhaa40000hhlla0000ha4ah0000hhjd1he00v248v00342c24300444444400c24342c009li000000';

/** The rows of each character; in a row, 16 is the leftmost dot and 1 the rightmost. */
export const FONT: ReadonlyMap<string, readonly number[]> = new Map(
  Array.from({ length: ROWS.length / 9 }, (_, i) => [
    String.fromCharCode(32 + i),
    [...ROWS.slice(i * 9, i * 9 + 9)].map(digit => parseInt(digit, 32)),
  ]),
);
