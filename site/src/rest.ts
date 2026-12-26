/**
 * The word "Rest." in Geist's own outlines (SIL Open Font License), 1000 units high, with its foot at 0. It is a
 * window: what lies behind it is seen through the letters, and its full stop opens until it is the whole screen.
 */
const WORD =
  "M80 0 L80 -710 L377 -710 Q454 -710 510 -684 Q566 -658 597 -610 Q628 -562 628 -497 Q628 -448 607 -410 Q586 -372 550 -349 Q515 -326 472 -321 L467 -331 Q536 -331 574 -300 Q611 -269 616 -205 L634 0 L502 0 L487 -186 Q484 -228 460 -248 Q436 -268 380 -268 L210 -268 L210 0 Z M210 -382 L369 -382 Q428 -382 461 -410 Q494 -438 494 -489 Q494 -541 460 -569 Q427 -597 363 -597 L210 -597 Z M962 12 Q882 12 823 -22 Q764 -57 732 -120 Q700 -183 700 -267 Q700 -351 732 -414 Q764 -476 823 -511 Q881 -546 959 -546 Q1035 -546 1093 -512 Q1150 -478 1181 -414 Q1212 -350 1212 -260 L1212 -231 L833 -231 Q837 -161 871 -126 Q906 -90 963 -90 Q1006 -90 1034 -110 Q1063 -129 1074 -164 L1205 -156 Q1183 -78 1119 -33 Q1054 12 962 12 Z M833 -317 L1080 -317 Q1076 -382 1043 -414 Q1010 -445 959 -445 Q908 -445 874 -412 Q841 -379 833 -317 Z M1511 12 Q1430 12 1376 -11 Q1323 -34 1295 -75 Q1267 -116 1263 -168 L1394 -174 Q1401 -132 1428 -109 Q1455 -86 1512 -86 Q1557 -86 1580 -100 Q1604 -115 1604 -146 Q1604 -164 1596 -176 Q1587 -188 1563 -197 Q1538 -206 1491 -215 Q1410 -229 1364 -250 Q1318 -270 1300 -301 Q1281 -332 1281 -378 Q1281 -453 1338 -499 Q1396 -546 1507 -546 Q1584 -546 1634 -522 Q1683 -497 1708 -457 Q1734 -416 1738 -366 L1608 -360 Q1607 -385 1596 -405 Q1585 -425 1563 -437 Q1541 -448 1505 -448 Q1460 -448 1437 -430 Q1413 -412 1413 -382 Q1413 -361 1423 -347 Q1432 -333 1455 -324 Q1478 -316 1518 -309 Q1600 -297 1648 -276 Q1696 -255 1717 -224 Q1737 -192 1737 -148 Q1737 -71 1676 -30 Q1614 12 1511 12 Z M2033 0 Q1953 0 1915 -37 Q1878 -74 1878 -153 L1878 -659 L2006 -659 L2006 -165 Q2006 -128 2022 -113 Q2038 -99 2072 -99 L2147 -99 L2147 0 Z M1794 -435 L1794 -534 L2147 -534 L2147 -435 Z M2187 0 L2187 -140 L2333 -140 L2333 0 Z";
/** The word's own edges, and the middle and size of its full stop. */
export const BOX = { left: 80, right: 2333, top: -710, foot: 12 };
export const STOP = { x: 2260, y: -70, width: 146, height: 140 };

const PARTS = WORD.match(/[MLQZ]|-?\d+/g)!;

/** The word as a clip-path, `scale` times its size, with the point (`x`, `y`) of the word at (`atX`, `atY`) on the screen. */
export function word(scale: number, x: number, y: number, atX: number, atY: number): string {
  let isX = true;
  let path = "";
  for (const p of PARTS) {
    if (p >= "A") {
      path += p;
      isX = true;
      continue;
    }
    path += `${((isX ? (Number(p) - x) * scale + atX : (Number(p) - y) * scale + atY)).toFixed(1)} `;
    isX = !isX;
  }
  return `path("${path}")`;
}
