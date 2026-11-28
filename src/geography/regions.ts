const eu =
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(
    " ",
  );
const eeaEfta = ["IS", "LI", "NO"];

// Broad hiring labels use the definitions in docs/configuration.md.
export const regionAliases = [
  {
    names: ["EU", "European Union"],
    countries: eu,
  },
  {
    names: ["EEA", "European Economic Area"],
    countries: [...eu, ...eeaEfta],
  },
  {
    names: ["Schengen", "Schengen Area"],
    countries: [
      ...eu.filter((code) => code !== "CY" && code !== "IE"),
      ...eeaEfta,
      "CH",
    ],
  },
  {
    names: ["Europe"],
    countries: `BY BG CZ HU PL MD RO RU SK UA
      AX DK EE FO FI GG IS IE IM JE LV LT NO SJ SE GB
      AL AD BA HR GI GR VA IT MT ME MK PT SM RS SI ES
      AT BE FR DE LI LU MC NL CH`.split(/\s+/u),
  },
  { names: ["DACH"], countries: ["DE", "AT", "CH"] },
  { names: ["Benelux"], countries: ["BE", "NL", "LU"] },
  { names: ["Nordics"], countries: ["DK", "FI", "IS", "NO", "SE"] },
  { names: ["Baltics"], countries: ["EE", "LV", "LT"] },
  { names: ["Iberia"], countries: ["ES", "PT"] },
  { names: ["UK & Ireland"], countries: ["GB", "IE"] },
  { names: ["North America"], countries: ["US", "CA"] },
  {
    names: ["LATAM", "Latin America", "Latin America and the Caribbean"],
    countries:
      `AG AI AR AW BB BL BO BQ BR BS BV BZ CL CO CR CU CW DM DO EC FK GD
      GF GP GS GT GY HN HT JM KN KY LC MF MQ MS MX NI PA PE PR PY SR SV
      SX TC TT UY VC VE VG VI`.split(/\s+/u),
  },
  {
    names: ["APAC", "Asia Pacific"],
    countries:
      `AF AS AU BD BN BT CC CK CN CX FJ FM GU HK HM ID IN JP KH KI KP KR
      LA LK MH MM MN MO MP MV MY NC NF NP NR NU NZ PF PG PH PK PN PW SB
      SG TH TK TL TO TV TW UM VN VU WF WS`.split(/\s+/u),
  },
  {
    names: ["EMEA", "Europe, Middle East and Africa"],
    countries:
      `AD AE AL AM AO AT AX AZ BA BE BF BG BH BI BJ BW BY CD CF CG CH CI
      CM CV CY CZ DE DJ DK DZ EE EG EH ER ES ET FI FO FR GA GB GE GG GH
      GI GM GN GQ GR GW HR HU IE IL IM IO IQ IR IS IT JE JO KE KM KW LB
      LI LR LS LT LU LV LY MA MC MD ME MG MK ML MR MT MU MW MZ NA NE NG
      NL NO OM PL PS PT QA RE RO RS RU RW SA SC SD SE SH SI SJ SK SL SM
      SN SO SS ST SY SZ TD TF TG TN TR TZ UA UG VA YE YT ZA ZM ZW`.split(
        /\s+/u,
      ),
  },
  {
    names: ["MENA", "Middle East and North Africa"],
    countries:
      `AE BH DJ DZ EG IL IQ IR JO KW LB LY MA MT OM PS QA SA SY TN YE`.split(
        /\s+/u,
      ),
  },
] as const;
