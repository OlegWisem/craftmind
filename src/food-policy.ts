// Optional food scouting must not pull a well-fed player away from production.
// Real hunger, eating and farm/baking tasks still take priority elsewhere.
export function optionalFoodTripDue(food: number, meals: number, foodAtHome: boolean) {
  return meals === 0 && !foodAtHome && food < 16;
}
