/**
 * Unit conversions: every unit of a kind to every other, by name (`feetToMetres`), and all of them by name in
 * `CONVERSIONS`. Each multiplies by the ratio of the two units' sizes in the kind's base unit (metres, grams,
 * litres, seconds, square metres). US customary measures for volume.
 */

// ------------------------------------------------------------ length

/** Metres to kilometres (length): one metre is 0.001 kilometres. */
export function metresToKilometres(value: number): number {
  return value * 0.001;
}

/** Metres to centimetres (length): one metre is 100 centimetres. */
export function metresToCentimetres(value: number): number {
  return value * 100;
}

/** Metres to millimetres (length): one metre is 1000 millimetres. */
export function metresToMillimetres(value: number): number {
  return value * 1000;
}

/** Metres to inches (length): one metre is 39.3700787402 inches. */
export function metresToInches(value: number): number {
  return value * 39.3700787402;
}

/** Metres to feet (length): one metre is 3.28083989501 feet. */
export function metresToFeet(value: number): number {
  return value * 3.28083989501;
}

/** Metres to yards (length): one metre is 1.09361329834 yards. */
export function metresToYards(value: number): number {
  return value * 1.09361329834;
}

/** Metres to miles (length): one metre is 0.000621371192237 miles. */
export function metresToMiles(value: number): number {
  return value * 0.000621371192237;
}

/** Metres to nautical miles (length): one metre is 0.000539956803456 nautical miles. */
export function metresToNauticalMiles(value: number): number {
  return value * 0.000539956803456;
}

/** Metres to furlongs (length): one metre is 0.0049709695379 furlongs. */
export function metresToFurlongs(value: number): number {
  return value * 0.0049709695379;
}

/** Kilometres to metres (length): one kilometre is 1000 metres. */
export function kilometresToMetres(value: number): number {
  return value * 1000;
}

/** Kilometres to centimetres (length): one kilometre is 100000 centimetres. */
export function kilometresToCentimetres(value: number): number {
  return value * 100000;
}

/** Kilometres to millimetres (length): one kilometre is 1000000 millimetres. */
export function kilometresToMillimetres(value: number): number {
  return value * 1000000;
}

/** Kilometres to inches (length): one kilometre is 39370.0787402 inches. */
export function kilometresToInches(value: number): number {
  return value * 39370.0787402;
}

/** Kilometres to feet (length): one kilometre is 3280.83989501 feet. */
export function kilometresToFeet(value: number): number {
  return value * 3280.83989501;
}

/** Kilometres to yards (length): one kilometre is 1093.61329834 yards. */
export function kilometresToYards(value: number): number {
  return value * 1093.61329834;
}

/** Kilometres to miles (length): one kilometre is 0.621371192237 miles. */
export function kilometresToMiles(value: number): number {
  return value * 0.621371192237;
}

/** Kilometres to nautical miles (length): one kilometre is 0.539956803456 nautical miles. */
export function kilometresToNauticalMiles(value: number): number {
  return value * 0.539956803456;
}

/** Kilometres to furlongs (length): one kilometre is 4.9709695379 furlongs. */
export function kilometresToFurlongs(value: number): number {
  return value * 4.9709695379;
}

/** Centimetres to metres (length): one centimetre is 0.01 metres. */
export function centimetresToMetres(value: number): number {
  return value * 0.01;
}

/** Centimetres to kilometres (length): one centimetre is 0.00001 kilometres. */
export function centimetresToKilometres(value: number): number {
  return value * 0.00001;
}

/** Centimetres to millimetres (length): one centimetre is 10 millimetres. */
export function centimetresToMillimetres(value: number): number {
  return value * 10;
}

/** Centimetres to inches (length): one centimetre is 0.393700787402 inches. */
export function centimetresToInches(value: number): number {
  return value * 0.393700787402;
}

/** Centimetres to feet (length): one centimetre is 0.0328083989501 feet. */
export function centimetresToFeet(value: number): number {
  return value * 0.0328083989501;
}

/** Centimetres to yards (length): one centimetre is 0.0109361329834 yards. */
export function centimetresToYards(value: number): number {
  return value * 0.0109361329834;
}

/** Centimetres to miles (length): one centimetre is 0.00000621371192237 miles. */
export function centimetresToMiles(value: number): number {
  return value * 0.00000621371192237;
}

/** Centimetres to nautical miles (length): one centimetre is 0.00000539956803456 nautical miles. */
export function centimetresToNauticalMiles(value: number): number {
  return value * 0.00000539956803456;
}

/** Centimetres to furlongs (length): one centimetre is 0.000049709695379 furlongs. */
export function centimetresToFurlongs(value: number): number {
  return value * 0.000049709695379;
}

/** Millimetres to metres (length): one millimetre is 0.001 metres. */
export function millimetresToMetres(value: number): number {
  return value * 0.001;
}

/** Millimetres to kilometres (length): one millimetre is 0.000001 kilometres. */
export function millimetresToKilometres(value: number): number {
  return value * 0.000001;
}

/** Millimetres to centimetres (length): one millimetre is 0.1 centimetres. */
export function millimetresToCentimetres(value: number): number {
  return value * 0.1;
}

/** Millimetres to inches (length): one millimetre is 0.0393700787402 inches. */
export function millimetresToInches(value: number): number {
  return value * 0.0393700787402;
}

/** Millimetres to feet (length): one millimetre is 0.00328083989501 feet. */
export function millimetresToFeet(value: number): number {
  return value * 0.00328083989501;
}

/** Millimetres to yards (length): one millimetre is 0.00109361329834 yards. */
export function millimetresToYards(value: number): number {
  return value * 0.00109361329834;
}

/** Millimetres to miles (length): one millimetre is 6.21371192237e-7 miles. */
export function millimetresToMiles(value: number): number {
  return value * 6.21371192237e-7;
}

/** Millimetres to nautical miles (length): one millimetre is 5.39956803456e-7 nautical miles. */
export function millimetresToNauticalMiles(value: number): number {
  return value * 5.39956803456e-7;
}

/** Millimetres to furlongs (length): one millimetre is 0.0000049709695379 furlongs. */
export function millimetresToFurlongs(value: number): number {
  return value * 0.0000049709695379;
}

/** Inches to metres (length): one inch is 0.0254 metres. */
export function inchesToMetres(value: number): number {
  return value * 0.0254;
}

/** Inches to kilometres (length): one inch is 0.0000254 kilometres. */
export function inchesToKilometres(value: number): number {
  return value * 0.0000254;
}

/** Inches to centimetres (length): one inch is 2.54 centimetres. */
export function inchesToCentimetres(value: number): number {
  return value * 2.54;
}

/** Inches to millimetres (length): one inch is 25.4 millimetres. */
export function inchesToMillimetres(value: number): number {
  return value * 25.4;
}

/** Inches to feet (length): one inch is 0.0833333333333 feet. */
export function inchesToFeet(value: number): number {
  return value * 0.0833333333333;
}

/** Inches to yards (length): one inch is 0.0277777777778 yards. */
export function inchesToYards(value: number): number {
  return value * 0.0277777777778;
}

/** Inches to miles (length): one inch is 0.0000157828282828 miles. */
export function inchesToMiles(value: number): number {
  return value * 0.0000157828282828;
}

/** Inches to nautical miles (length): one inch is 0.0000137149028078 nautical miles. */
export function inchesToNauticalMiles(value: number): number {
  return value * 0.0000137149028078;
}

/** Inches to furlongs (length): one inch is 0.000126262626263 furlongs. */
export function inchesToFurlongs(value: number): number {
  return value * 0.000126262626263;
}

/** Feet to metres (length): one foot is 0.3048 metres. */
export function feetToMetres(value: number): number {
  return value * 0.3048;
}

/** Feet to kilometres (length): one foot is 0.0003048 kilometres. */
export function feetToKilometres(value: number): number {
  return value * 0.0003048;
}

/** Feet to centimetres (length): one foot is 30.48 centimetres. */
export function feetToCentimetres(value: number): number {
  return value * 30.48;
}

/** Feet to millimetres (length): one foot is 304.8 millimetres. */
export function feetToMillimetres(value: number): number {
  return value * 304.8;
}

/** Feet to inches (length): one foot is 12 inches. */
export function feetToInches(value: number): number {
  return value * 12;
}

/** Feet to yards (length): one foot is 0.333333333333 yards. */
export function feetToYards(value: number): number {
  return value * 0.333333333333;
}

/** Feet to miles (length): one foot is 0.000189393939394 miles. */
export function feetToMiles(value: number): number {
  return value * 0.000189393939394;
}

/** Feet to nautical miles (length): one foot is 0.000164578833693 nautical miles. */
export function feetToNauticalMiles(value: number): number {
  return value * 0.000164578833693;
}

/** Feet to furlongs (length): one foot is 0.00151515151515 furlongs. */
export function feetToFurlongs(value: number): number {
  return value * 0.00151515151515;
}

/** Yards to metres (length): one yard is 0.9144 metres. */
export function yardsToMetres(value: number): number {
  return value * 0.9144;
}

/** Yards to kilometres (length): one yard is 0.0009144 kilometres. */
export function yardsToKilometres(value: number): number {
  return value * 0.0009144;
}

/** Yards to centimetres (length): one yard is 91.44 centimetres. */
export function yardsToCentimetres(value: number): number {
  return value * 91.44;
}

/** Yards to millimetres (length): one yard is 914.4 millimetres. */
export function yardsToMillimetres(value: number): number {
  return value * 914.4;
}

/** Yards to inches (length): one yard is 36 inches. */
export function yardsToInches(value: number): number {
  return value * 36;
}

/** Yards to feet (length): one yard is 3 feet. */
export function yardsToFeet(value: number): number {
  return value * 3;
}

/** Yards to miles (length): one yard is 0.000568181818182 miles. */
export function yardsToMiles(value: number): number {
  return value * 0.000568181818182;
}

/** Yards to nautical miles (length): one yard is 0.00049373650108 nautical miles. */
export function yardsToNauticalMiles(value: number): number {
  return value * 0.00049373650108;
}

/** Yards to furlongs (length): one yard is 0.00454545454545 furlongs. */
export function yardsToFurlongs(value: number): number {
  return value * 0.00454545454545;
}

/** Miles to metres (length): one mile is 1609.344 metres. */
export function milesToMetres(value: number): number {
  return value * 1609.344;
}

/** Miles to kilometres (length): one mile is 1.609344 kilometres. */
export function milesToKilometres(value: number): number {
  return value * 1.609344;
}

/** Miles to centimetres (length): one mile is 160934.4 centimetres. */
export function milesToCentimetres(value: number): number {
  return value * 160934.4;
}

/** Miles to millimetres (length): one mile is 1609344 millimetres. */
export function milesToMillimetres(value: number): number {
  return value * 1609344;
}

/** Miles to inches (length): one mile is 63360 inches. */
export function milesToInches(value: number): number {
  return value * 63360;
}

/** Miles to feet (length): one mile is 5280 feet. */
export function milesToFeet(value: number): number {
  return value * 5280;
}

/** Miles to yards (length): one mile is 1760 yards. */
export function milesToYards(value: number): number {
  return value * 1760;
}

/** Miles to nautical miles (length): one mile is 0.868976241901 nautical miles. */
export function milesToNauticalMiles(value: number): number {
  return value * 0.868976241901;
}

/** Miles to furlongs (length): one mile is 8 furlongs. */
export function milesToFurlongs(value: number): number {
  return value * 8;
}

/** Nautical miles to metres (length): one nautical mile is 1852 metres. */
export function nauticalMilesToMetres(value: number): number {
  return value * 1852;
}

/** Nautical miles to kilometres (length): one nautical mile is 1.852 kilometres. */
export function nauticalMilesToKilometres(value: number): number {
  return value * 1.852;
}

/** Nautical miles to centimetres (length): one nautical mile is 185200 centimetres. */
export function nauticalMilesToCentimetres(value: number): number {
  return value * 185200;
}

/** Nautical miles to millimetres (length): one nautical mile is 1852000 millimetres. */
export function nauticalMilesToMillimetres(value: number): number {
  return value * 1852000;
}

/** Nautical miles to inches (length): one nautical mile is 72913.3858268 inches. */
export function nauticalMilesToInches(value: number): number {
  return value * 72913.3858268;
}

/** Nautical miles to feet (length): one nautical mile is 6076.11548556 feet. */
export function nauticalMilesToFeet(value: number): number {
  return value * 6076.11548556;
}

/** Nautical miles to yards (length): one nautical mile is 2025.37182852 yards. */
export function nauticalMilesToYards(value: number): number {
  return value * 2025.37182852;
}

/** Nautical miles to miles (length): one nautical mile is 1.15077944802 miles. */
export function nauticalMilesToMiles(value: number): number {
  return value * 1.15077944802;
}

/** Nautical miles to furlongs (length): one nautical mile is 9.20623558419 furlongs. */
export function nauticalMilesToFurlongs(value: number): number {
  return value * 9.20623558419;
}

/** Furlongs to metres (length): one furlong is 201.168 metres. */
export function furlongsToMetres(value: number): number {
  return value * 201.168;
}

/** Furlongs to kilometres (length): one furlong is 0.201168 kilometres. */
export function furlongsToKilometres(value: number): number {
  return value * 0.201168;
}

/** Furlongs to centimetres (length): one furlong is 20116.8 centimetres. */
export function furlongsToCentimetres(value: number): number {
  return value * 20116.8;
}

/** Furlongs to millimetres (length): one furlong is 201168 millimetres. */
export function furlongsToMillimetres(value: number): number {
  return value * 201168;
}

/** Furlongs to inches (length): one furlong is 7920 inches. */
export function furlongsToInches(value: number): number {
  return value * 7920;
}

/** Furlongs to feet (length): one furlong is 660 feet. */
export function furlongsToFeet(value: number): number {
  return value * 660;
}

/** Furlongs to yards (length): one furlong is 220 yards. */
export function furlongsToYards(value: number): number {
  return value * 220;
}

/** Furlongs to miles (length): one furlong is 0.125 miles. */
export function furlongsToMiles(value: number): number {
  return value * 0.125;
}

/** Furlongs to nautical miles (length): one furlong is 0.108622030238 nautical miles. */
export function furlongsToNauticalMiles(value: number): number {
  return value * 0.108622030238;
}

// ------------------------------------------------------------ mass

/** Grams to kilograms (mass): one gram is 0.001 kilograms. */
export function gramsToKilograms(value: number): number {
  return value * 0.001;
}

/** Grams to tonnes (mass): one gram is 0.000001 tonnes. */
export function gramsToTonnes(value: number): number {
  return value * 0.000001;
}

/** Grams to ounces (mass): one gram is 0.0352739619496 ounces. */
export function gramsToOunces(value: number): number {
  return value * 0.0352739619496;
}

/** Grams to pounds (mass): one gram is 0.00220462262185 pounds. */
export function gramsToPounds(value: number): number {
  return value * 0.00220462262185;
}

/** Grams to stones (mass): one gram is 0.000157473044418 stones. */
export function gramsToStones(value: number): number {
  return value * 0.000157473044418;
}

/** Kilograms to grams (mass): one kilogram is 1000 grams. */
export function kilogramsToGrams(value: number): number {
  return value * 1000;
}

/** Kilograms to tonnes (mass): one kilogram is 0.001 tonnes. */
export function kilogramsToTonnes(value: number): number {
  return value * 0.001;
}

/** Kilograms to ounces (mass): one kilogram is 35.2739619496 ounces. */
export function kilogramsToOunces(value: number): number {
  return value * 35.2739619496;
}

/** Kilograms to pounds (mass): one kilogram is 2.20462262185 pounds. */
export function kilogramsToPounds(value: number): number {
  return value * 2.20462262185;
}

/** Kilograms to stones (mass): one kilogram is 0.157473044418 stones. */
export function kilogramsToStones(value: number): number {
  return value * 0.157473044418;
}

/** Tonnes to grams (mass): one tonne is 1000000 grams. */
export function tonnesToGrams(value: number): number {
  return value * 1000000;
}

/** Tonnes to kilograms (mass): one tonne is 1000 kilograms. */
export function tonnesToKilograms(value: number): number {
  return value * 1000;
}

/** Tonnes to ounces (mass): one tonne is 35273.9619496 ounces. */
export function tonnesToOunces(value: number): number {
  return value * 35273.9619496;
}

/** Tonnes to pounds (mass): one tonne is 2204.62262185 pounds. */
export function tonnesToPounds(value: number): number {
  return value * 2204.62262185;
}

/** Tonnes to stones (mass): one tonne is 157.473044418 stones. */
export function tonnesToStones(value: number): number {
  return value * 157.473044418;
}

/** Ounces to grams (mass): one ounce is 28.349523125 grams. */
export function ouncesToGrams(value: number): number {
  return value * 28.349523125;
}

/** Ounces to kilograms (mass): one ounce is 0.028349523125 kilograms. */
export function ouncesToKilograms(value: number): number {
  return value * 0.028349523125;
}

/** Ounces to tonnes (mass): one ounce is 0.000028349523125 tonnes. */
export function ouncesToTonnes(value: number): number {
  return value * 0.000028349523125;
}

/** Ounces to pounds (mass): one ounce is 0.0625 pounds. */
export function ouncesToPounds(value: number): number {
  return value * 0.0625;
}

/** Ounces to stones (mass): one ounce is 0.00446428571429 stones. */
export function ouncesToStones(value: number): number {
  return value * 0.00446428571429;
}

/** Pounds to grams (mass): one pound is 453.59237 grams. */
export function poundsToGrams(value: number): number {
  return value * 453.59237;
}

/** Pounds to kilograms (mass): one pound is 0.45359237 kilograms. */
export function poundsToKilograms(value: number): number {
  return value * 0.45359237;
}

/** Pounds to tonnes (mass): one pound is 0.00045359237 tonnes. */
export function poundsToTonnes(value: number): number {
  return value * 0.00045359237;
}

/** Pounds to ounces (mass): one pound is 16 ounces. */
export function poundsToOunces(value: number): number {
  return value * 16;
}

/** Pounds to stones (mass): one pound is 0.0714285714286 stones. */
export function poundsToStones(value: number): number {
  return value * 0.0714285714286;
}

/** Stones to grams (mass): one stone is 6350.29318 grams. */
export function stonesToGrams(value: number): number {
  return value * 6350.29318;
}

/** Stones to kilograms (mass): one stone is 6.35029318 kilograms. */
export function stonesToKilograms(value: number): number {
  return value * 6.35029318;
}

/** Stones to tonnes (mass): one stone is 0.00635029318 tonnes. */
export function stonesToTonnes(value: number): number {
  return value * 0.00635029318;
}

/** Stones to ounces (mass): one stone is 224 ounces. */
export function stonesToOunces(value: number): number {
  return value * 224;
}

/** Stones to pounds (mass): one stone is 14 pounds. */
export function stonesToPounds(value: number): number {
  return value * 14;
}

// ------------------------------------------------------------ volume

/** Litres to millilitres (volume): one litre is 1000 millilitres. */
export function litresToMillilitres(value: number): number {
  return value * 1000;
}

/** Litres to gallons (volume): one litre is 0.264172052358 gallons. */
export function litresToGallons(value: number): number {
  return value * 0.264172052358;
}

/** Litres to quarts (volume): one litre is 1.05668820943 quarts. */
export function litresToQuarts(value: number): number {
  return value * 1.05668820943;
}

/** Litres to pints (volume): one litre is 2.11337641887 pints. */
export function litresToPints(value: number): number {
  return value * 2.11337641887;
}

/** Litres to cups (volume): one litre is 4.22675283773 cups. */
export function litresToCups(value: number): number {
  return value * 4.22675283773;
}

/** Litres to fluid ounces (volume): one litre is 33.8140227018 fluid ounces. */
export function litresToFluidOunces(value: number): number {
  return value * 33.8140227018;
}

/** Litres to tablespoons (volume): one litre is 67.6280454037 tablespoons. */
export function litresToTablespoons(value: number): number {
  return value * 67.6280454037;
}

/** Litres to teaspoons (volume): one litre is 202.884136211 teaspoons. */
export function litresToTeaspoons(value: number): number {
  return value * 202.884136211;
}

/** Millilitres to litres (volume): one millilitre is 0.001 litres. */
export function millilitresToLitres(value: number): number {
  return value * 0.001;
}

/** Millilitres to gallons (volume): one millilitre is 0.000264172052358 gallons. */
export function millilitresToGallons(value: number): number {
  return value * 0.000264172052358;
}

/** Millilitres to quarts (volume): one millilitre is 0.00105668820943 quarts. */
export function millilitresToQuarts(value: number): number {
  return value * 0.00105668820943;
}

/** Millilitres to pints (volume): one millilitre is 0.00211337641887 pints. */
export function millilitresToPints(value: number): number {
  return value * 0.00211337641887;
}

/** Millilitres to cups (volume): one millilitre is 0.00422675283773 cups. */
export function millilitresToCups(value: number): number {
  return value * 0.00422675283773;
}

/** Millilitres to fluid ounces (volume): one millilitre is 0.0338140227018 fluid ounces. */
export function millilitresToFluidOunces(value: number): number {
  return value * 0.0338140227018;
}

/** Millilitres to tablespoons (volume): one millilitre is 0.0676280454037 tablespoons. */
export function millilitresToTablespoons(value: number): number {
  return value * 0.0676280454037;
}

/** Millilitres to teaspoons (volume): one millilitre is 0.202884136211 teaspoons. */
export function millilitresToTeaspoons(value: number): number {
  return value * 0.202884136211;
}

/** Gallons to litres (volume): one US gallon is 3.785411784 litres. */
export function gallonsToLitres(value: number): number {
  return value * 3.785411784;
}

/** Gallons to millilitres (volume): one US gallon is 3785.411784 millilitres. */
export function gallonsToMillilitres(value: number): number {
  return value * 3785.411784;
}

/** Gallons to quarts (volume): one US gallon is 4 quarts. */
export function gallonsToQuarts(value: number): number {
  return value * 4;
}

/** Gallons to pints (volume): one US gallon is 8 pints. */
export function gallonsToPints(value: number): number {
  return value * 8;
}

/** Gallons to cups (volume): one US gallon is 16 cups. */
export function gallonsToCups(value: number): number {
  return value * 16;
}

/** Gallons to fluid ounces (volume): one US gallon is 128 fluid ounces. */
export function gallonsToFluidOunces(value: number): number {
  return value * 128;
}

/** Gallons to tablespoons (volume): one US gallon is 256 tablespoons. */
export function gallonsToTablespoons(value: number): number {
  return value * 256;
}

/** Gallons to teaspoons (volume): one US gallon is 768 teaspoons. */
export function gallonsToTeaspoons(value: number): number {
  return value * 768;
}

/** Quarts to litres (volume): one US quart is 0.946352946 litres. */
export function quartsToLitres(value: number): number {
  return value * 0.946352946;
}

/** Quarts to millilitres (volume): one US quart is 946.352946 millilitres. */
export function quartsToMillilitres(value: number): number {
  return value * 946.352946;
}

/** Quarts to gallons (volume): one US quart is 0.25 gallons. */
export function quartsToGallons(value: number): number {
  return value * 0.25;
}

/** Quarts to pints (volume): one US quart is 2 pints. */
export function quartsToPints(value: number): number {
  return value * 2;
}

/** Quarts to cups (volume): one US quart is 4 cups. */
export function quartsToCups(value: number): number {
  return value * 4;
}

/** Quarts to fluid ounces (volume): one US quart is 32 fluid ounces. */
export function quartsToFluidOunces(value: number): number {
  return value * 32;
}

/** Quarts to tablespoons (volume): one US quart is 64 tablespoons. */
export function quartsToTablespoons(value: number): number {
  return value * 64;
}

/** Quarts to teaspoons (volume): one US quart is 192 teaspoons. */
export function quartsToTeaspoons(value: number): number {
  return value * 192;
}

/** Pints to litres (volume): one US pint is 0.473176473 litres. */
export function pintsToLitres(value: number): number {
  return value * 0.473176473;
}

/** Pints to millilitres (volume): one US pint is 473.176473 millilitres. */
export function pintsToMillilitres(value: number): number {
  return value * 473.176473;
}

/** Pints to gallons (volume): one US pint is 0.125 gallons. */
export function pintsToGallons(value: number): number {
  return value * 0.125;
}

/** Pints to quarts (volume): one US pint is 0.5 quarts. */
export function pintsToQuarts(value: number): number {
  return value * 0.5;
}

/** Pints to cups (volume): one US pint is 2 cups. */
export function pintsToCups(value: number): number {
  return value * 2;
}

/** Pints to fluid ounces (volume): one US pint is 16 fluid ounces. */
export function pintsToFluidOunces(value: number): number {
  return value * 16;
}

/** Pints to tablespoons (volume): one US pint is 32 tablespoons. */
export function pintsToTablespoons(value: number): number {
  return value * 32;
}

/** Pints to teaspoons (volume): one US pint is 96 teaspoons. */
export function pintsToTeaspoons(value: number): number {
  return value * 96;
}

/** Cups to litres (volume): one US cup is 0.2365882365 litres. */
export function cupsToLitres(value: number): number {
  return value * 0.2365882365;
}

/** Cups to millilitres (volume): one US cup is 236.5882365 millilitres. */
export function cupsToMillilitres(value: number): number {
  return value * 236.5882365;
}

/** Cups to gallons (volume): one US cup is 0.0625 gallons. */
export function cupsToGallons(value: number): number {
  return value * 0.0625;
}

/** Cups to quarts (volume): one US cup is 0.25 quarts. */
export function cupsToQuarts(value: number): number {
  return value * 0.25;
}

/** Cups to pints (volume): one US cup is 0.5 pints. */
export function cupsToPints(value: number): number {
  return value * 0.5;
}

/** Cups to fluid ounces (volume): one US cup is 8 fluid ounces. */
export function cupsToFluidOunces(value: number): number {
  return value * 8;
}

/** Cups to tablespoons (volume): one US cup is 16 tablespoons. */
export function cupsToTablespoons(value: number): number {
  return value * 16;
}

/** Cups to teaspoons (volume): one US cup is 48 teaspoons. */
export function cupsToTeaspoons(value: number): number {
  return value * 48;
}

/** Fluid ounces to litres (volume): one US fluid ounce is 0.0295735295625 litres. */
export function fluidOuncesToLitres(value: number): number {
  return value * 0.0295735295625;
}

/** Fluid ounces to millilitres (volume): one US fluid ounce is 29.5735295625 millilitres. */
export function fluidOuncesToMillilitres(value: number): number {
  return value * 29.5735295625;
}

/** Fluid ounces to gallons (volume): one US fluid ounce is 0.0078125 gallons. */
export function fluidOuncesToGallons(value: number): number {
  return value * 0.0078125;
}

/** Fluid ounces to quarts (volume): one US fluid ounce is 0.03125 quarts. */
export function fluidOuncesToQuarts(value: number): number {
  return value * 0.03125;
}

/** Fluid ounces to pints (volume): one US fluid ounce is 0.0625 pints. */
export function fluidOuncesToPints(value: number): number {
  return value * 0.0625;
}

/** Fluid ounces to cups (volume): one US fluid ounce is 0.125 cups. */
export function fluidOuncesToCups(value: number): number {
  return value * 0.125;
}

/** Fluid ounces to tablespoons (volume): one US fluid ounce is 2 tablespoons. */
export function fluidOuncesToTablespoons(value: number): number {
  return value * 2;
}

/** Fluid ounces to teaspoons (volume): one US fluid ounce is 6 teaspoons. */
export function fluidOuncesToTeaspoons(value: number): number {
  return value * 6;
}

/** Tablespoons to litres (volume): one US tablespoon is 0.0147867647812 litres. */
export function tablespoonsToLitres(value: number): number {
  return value * 0.0147867647812;
}

/** Tablespoons to millilitres (volume): one US tablespoon is 14.7867647812 millilitres. */
export function tablespoonsToMillilitres(value: number): number {
  return value * 14.7867647812;
}

/** Tablespoons to gallons (volume): one US tablespoon is 0.00390625 gallons. */
export function tablespoonsToGallons(value: number): number {
  return value * 0.00390625;
}

/** Tablespoons to quarts (volume): one US tablespoon is 0.015625 quarts. */
export function tablespoonsToQuarts(value: number): number {
  return value * 0.015625;
}

/** Tablespoons to pints (volume): one US tablespoon is 0.03125 pints. */
export function tablespoonsToPints(value: number): number {
  return value * 0.03125;
}

/** Tablespoons to cups (volume): one US tablespoon is 0.0625 cups. */
export function tablespoonsToCups(value: number): number {
  return value * 0.0625;
}

/** Tablespoons to fluid ounces (volume): one US tablespoon is 0.5 fluid ounces. */
export function tablespoonsToFluidOunces(value: number): number {
  return value * 0.5;
}

/** Tablespoons to teaspoons (volume): one US tablespoon is 3 teaspoons. */
export function tablespoonsToTeaspoons(value: number): number {
  return value * 3;
}

/** Teaspoons to litres (volume): one US teaspoon is 0.00492892159375 litres. */
export function teaspoonsToLitres(value: number): number {
  return value * 0.00492892159375;
}

/** Teaspoons to millilitres (volume): one US teaspoon is 4.92892159375 millilitres. */
export function teaspoonsToMillilitres(value: number): number {
  return value * 4.92892159375;
}

/** Teaspoons to gallons (volume): one US teaspoon is 0.00130208333333 gallons. */
export function teaspoonsToGallons(value: number): number {
  return value * 0.00130208333333;
}

/** Teaspoons to quarts (volume): one US teaspoon is 0.00520833333333 quarts. */
export function teaspoonsToQuarts(value: number): number {
  return value * 0.00520833333333;
}

/** Teaspoons to pints (volume): one US teaspoon is 0.0104166666667 pints. */
export function teaspoonsToPints(value: number): number {
  return value * 0.0104166666667;
}

/** Teaspoons to cups (volume): one US teaspoon is 0.0208333333333 cups. */
export function teaspoonsToCups(value: number): number {
  return value * 0.0208333333333;
}

/** Teaspoons to fluid ounces (volume): one US teaspoon is 0.166666666667 fluid ounces. */
export function teaspoonsToFluidOunces(value: number): number {
  return value * 0.166666666667;
}

/** Teaspoons to tablespoons (volume): one US teaspoon is 0.333333333333 tablespoons. */
export function teaspoonsToTablespoons(value: number): number {
  return value * 0.333333333333;
}

// ------------------------------------------------------------ time

/** Seconds to minutes (time): one second is 0.0166666666667 minutes. */
export function secondsToMinutes(value: number): number {
  return value * 0.0166666666667;
}

/** Seconds to hours (time): one second is 0.000277777777778 hours. */
export function secondsToHours(value: number): number {
  return value * 0.000277777777778;
}

/** Seconds to days (time): one second is 0.0000115740740741 days. */
export function secondsToDays(value: number): number {
  return value * 0.0000115740740741;
}

/** Seconds to weeks (time): one second is 0.00000165343915344 weeks. */
export function secondsToWeeks(value: number): number {
  return value * 0.00000165343915344;
}

/** Minutes to seconds (time): one minute is 60 seconds. */
export function minutesToSeconds(value: number): number {
  return value * 60;
}

/** Minutes to hours (time): one minute is 0.0166666666667 hours. */
export function minutesToHours(value: number): number {
  return value * 0.0166666666667;
}

/** Minutes to days (time): one minute is 0.000694444444444 days. */
export function minutesToDays(value: number): number {
  return value * 0.000694444444444;
}

/** Minutes to weeks (time): one minute is 0.0000992063492063 weeks. */
export function minutesToWeeks(value: number): number {
  return value * 0.0000992063492063;
}

/** Hours to seconds (time): one hour is 3600 seconds. */
export function hoursToSeconds(value: number): number {
  return value * 3600;
}

/** Hours to minutes (time): one hour is 60 minutes. */
export function hoursToMinutes(value: number): number {
  return value * 60;
}

/** Hours to days (time): one hour is 0.0416666666667 days. */
export function hoursToDays(value: number): number {
  return value * 0.0416666666667;
}

/** Hours to weeks (time): one hour is 0.00595238095238 weeks. */
export function hoursToWeeks(value: number): number {
  return value * 0.00595238095238;
}

/** Days to seconds (time): one day is 86400 seconds. */
export function daysToSeconds(value: number): number {
  return value * 86400;
}

/** Days to minutes (time): one day is 1440 minutes. */
export function daysToMinutes(value: number): number {
  return value * 1440;
}

/** Days to hours (time): one day is 24 hours. */
export function daysToHours(value: number): number {
  return value * 24;
}

/** Days to weeks (time): one day is 0.142857142857 weeks. */
export function daysToWeeks(value: number): number {
  return value * 0.142857142857;
}

/** Weeks to seconds (time): one week is 604800 seconds. */
export function weeksToSeconds(value: number): number {
  return value * 604800;
}

/** Weeks to minutes (time): one week is 10080 minutes. */
export function weeksToMinutes(value: number): number {
  return value * 10080;
}

/** Weeks to hours (time): one week is 168 hours. */
export function weeksToHours(value: number): number {
  return value * 168;
}

/** Weeks to days (time): one week is 7 days. */
export function weeksToDays(value: number): number {
  return value * 7;
}

// ------------------------------------------------------------ area

/** Square metres to hectares (area): one square metre is 0.0001 hectares. */
export function squareMetresToHectares(value: number): number {
  return value * 0.0001;
}

/** Square metres to acres (area): one square metre is 0.000247105381467 acres. */
export function squareMetresToAcres(value: number): number {
  return value * 0.000247105381467;
}

/** Square metres to square feet (area): one square metre is 10.7639104167 square feet. */
export function squareMetresToSquareFeet(value: number): number {
  return value * 10.7639104167;
}

/** Square metres to square miles (area): one square metre is 3.86102158542e-7 square miles. */
export function squareMetresToSquareMiles(value: number): number {
  return value * 3.86102158542e-7;
}

/** Hectares to square metres (area): one hectare is 10000 square metres. */
export function hectaresToSquareMetres(value: number): number {
  return value * 10000;
}

/** Hectares to acres (area): one hectare is 2.47105381467 acres. */
export function hectaresToAcres(value: number): number {
  return value * 2.47105381467;
}

/** Hectares to square feet (area): one hectare is 107639.104167 square feet. */
export function hectaresToSquareFeet(value: number): number {
  return value * 107639.104167;
}

/** Hectares to square miles (area): one hectare is 0.00386102158542 square miles. */
export function hectaresToSquareMiles(value: number): number {
  return value * 0.00386102158542;
}

/** Acres to square metres (area): one acre is 4046.8564224 square metres. */
export function acresToSquareMetres(value: number): number {
  return value * 4046.8564224;
}

/** Acres to hectares (area): one acre is 0.40468564224 hectares. */
export function acresToHectares(value: number): number {
  return value * 0.40468564224;
}

/** Acres to square feet (area): one acre is 43560 square feet. */
export function acresToSquareFeet(value: number): number {
  return value * 43560;
}

/** Acres to square miles (area): one acre is 0.0015625 square miles. */
export function acresToSquareMiles(value: number): number {
  return value * 0.0015625;
}

/** Square feet to square metres (area): one square foot is 0.09290304 square metres. */
export function squareFeetToSquareMetres(value: number): number {
  return value * 0.09290304;
}

/** Square feet to hectares (area): one square foot is 0.000009290304 hectares. */
export function squareFeetToHectares(value: number): number {
  return value * 0.000009290304;
}

/** Square feet to acres (area): one square foot is 0.0000229568411387 acres. */
export function squareFeetToAcres(value: number): number {
  return value * 0.0000229568411387;
}

/** Square feet to square miles (area): one square foot is 3.58700642792e-8 square miles. */
export function squareFeetToSquareMiles(value: number): number {
  return value * 3.58700642792e-8;
}

/** Square miles to square metres (area): one square mile is 2589988.11034 square metres. */
export function squareMilesToSquareMetres(value: number): number {
  return value * 2589988.11034;
}

/** Square miles to hectares (area): one square mile is 258.998811034 hectares. */
export function squareMilesToHectares(value: number): number {
  return value * 258.998811034;
}

/** Square miles to acres (area): one square mile is 640 acres. */
export function squareMilesToAcres(value: number): number {
  return value * 640;
}

/** Square miles to square feet (area): one square mile is 27878400 square feet. */
export function squareMilesToSquareFeet(value: number): number {
  return value * 27878400;
}

/** Every conversion, by its name. */
export const CONVERSIONS: Record<string, (value: number) => number> = {
  metresToKilometres,
  metresToCentimetres,
  metresToMillimetres,
  metresToInches,
  metresToFeet,
  metresToYards,
  metresToMiles,
  metresToNauticalMiles,
  metresToFurlongs,
  kilometresToMetres,
  kilometresToCentimetres,
  kilometresToMillimetres,
  kilometresToInches,
  kilometresToFeet,
  kilometresToYards,
  kilometresToMiles,
  kilometresToNauticalMiles,
  kilometresToFurlongs,
  centimetresToMetres,
  centimetresToKilometres,
  centimetresToMillimetres,
  centimetresToInches,
  centimetresToFeet,
  centimetresToYards,
  centimetresToMiles,
  centimetresToNauticalMiles,
  centimetresToFurlongs,
  millimetresToMetres,
  millimetresToKilometres,
  millimetresToCentimetres,
  millimetresToInches,
  millimetresToFeet,
  millimetresToYards,
  millimetresToMiles,
  millimetresToNauticalMiles,
  millimetresToFurlongs,
  inchesToMetres,
  inchesToKilometres,
  inchesToCentimetres,
  inchesToMillimetres,
  inchesToFeet,
  inchesToYards,
  inchesToMiles,
  inchesToNauticalMiles,
  inchesToFurlongs,
  feetToMetres,
  feetToKilometres,
  feetToCentimetres,
  feetToMillimetres,
  feetToInches,
  feetToYards,
  feetToMiles,
  feetToNauticalMiles,
  feetToFurlongs,
  yardsToMetres,
  yardsToKilometres,
  yardsToCentimetres,
  yardsToMillimetres,
  yardsToInches,
  yardsToFeet,
  yardsToMiles,
  yardsToNauticalMiles,
  yardsToFurlongs,
  milesToMetres,
  milesToKilometres,
  milesToCentimetres,
  milesToMillimetres,
  milesToInches,
  milesToFeet,
  milesToYards,
  milesToNauticalMiles,
  milesToFurlongs,
  nauticalMilesToMetres,
  nauticalMilesToKilometres,
  nauticalMilesToCentimetres,
  nauticalMilesToMillimetres,
  nauticalMilesToInches,
  nauticalMilesToFeet,
  nauticalMilesToYards,
  nauticalMilesToMiles,
  nauticalMilesToFurlongs,
  furlongsToMetres,
  furlongsToKilometres,
  furlongsToCentimetres,
  furlongsToMillimetres,
  furlongsToInches,
  furlongsToFeet,
  furlongsToYards,
  furlongsToMiles,
  furlongsToNauticalMiles,
  gramsToKilograms,
  gramsToTonnes,
  gramsToOunces,
  gramsToPounds,
  gramsToStones,
  kilogramsToGrams,
  kilogramsToTonnes,
  kilogramsToOunces,
  kilogramsToPounds,
  kilogramsToStones,
  tonnesToGrams,
  tonnesToKilograms,
  tonnesToOunces,
  tonnesToPounds,
  tonnesToStones,
  ouncesToGrams,
  ouncesToKilograms,
  ouncesToTonnes,
  ouncesToPounds,
  ouncesToStones,
  poundsToGrams,
  poundsToKilograms,
  poundsToTonnes,
  poundsToOunces,
  poundsToStones,
  stonesToGrams,
  stonesToKilograms,
  stonesToTonnes,
  stonesToOunces,
  stonesToPounds,
  litresToMillilitres,
  litresToGallons,
  litresToQuarts,
  litresToPints,
  litresToCups,
  litresToFluidOunces,
  litresToTablespoons,
  litresToTeaspoons,
  millilitresToLitres,
  millilitresToGallons,
  millilitresToQuarts,
  millilitresToPints,
  millilitresToCups,
  millilitresToFluidOunces,
  millilitresToTablespoons,
  millilitresToTeaspoons,
  gallonsToLitres,
  gallonsToMillilitres,
  gallonsToQuarts,
  gallonsToPints,
  gallonsToCups,
  gallonsToFluidOunces,
  gallonsToTablespoons,
  gallonsToTeaspoons,
  quartsToLitres,
  quartsToMillilitres,
  quartsToGallons,
  quartsToPints,
  quartsToCups,
  quartsToFluidOunces,
  quartsToTablespoons,
  quartsToTeaspoons,
  pintsToLitres,
  pintsToMillilitres,
  pintsToGallons,
  pintsToQuarts,
  pintsToCups,
  pintsToFluidOunces,
  pintsToTablespoons,
  pintsToTeaspoons,
  cupsToLitres,
  cupsToMillilitres,
  cupsToGallons,
  cupsToQuarts,
  cupsToPints,
  cupsToFluidOunces,
  cupsToTablespoons,
  cupsToTeaspoons,
  fluidOuncesToLitres,
  fluidOuncesToMillilitres,
  fluidOuncesToGallons,
  fluidOuncesToQuarts,
  fluidOuncesToPints,
  fluidOuncesToCups,
  fluidOuncesToTablespoons,
  fluidOuncesToTeaspoons,
  tablespoonsToLitres,
  tablespoonsToMillilitres,
  tablespoonsToGallons,
  tablespoonsToQuarts,
  tablespoonsToPints,
  tablespoonsToCups,
  tablespoonsToFluidOunces,
  tablespoonsToTeaspoons,
  teaspoonsToLitres,
  teaspoonsToMillilitres,
  teaspoonsToGallons,
  teaspoonsToQuarts,
  teaspoonsToPints,
  teaspoonsToCups,
  teaspoonsToFluidOunces,
  teaspoonsToTablespoons,
  secondsToMinutes,
  secondsToHours,
  secondsToDays,
  secondsToWeeks,
  minutesToSeconds,
  minutesToHours,
  minutesToDays,
  minutesToWeeks,
  hoursToSeconds,
  hoursToMinutes,
  hoursToDays,
  hoursToWeeks,
  daysToSeconds,
  daysToMinutes,
  daysToHours,
  daysToWeeks,
  weeksToSeconds,
  weeksToMinutes,
  weeksToHours,
  weeksToDays,
  squareMetresToHectares,
  squareMetresToAcres,
  squareMetresToSquareFeet,
  squareMetresToSquareMiles,
  hectaresToSquareMetres,
  hectaresToAcres,
  hectaresToSquareFeet,
  hectaresToSquareMiles,
  acresToSquareMetres,
  acresToHectares,
  acresToSquareFeet,
  acresToSquareMiles,
  squareFeetToSquareMetres,
  squareFeetToHectares,
  squareFeetToAcres,
  squareFeetToSquareMiles,
  squareMilesToSquareMetres,
  squareMilesToHectares,
  squareMilesToAcres,
  squareMilesToSquareFeet,
};
