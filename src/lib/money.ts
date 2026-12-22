export const toPaise = (rupees: number) => Math.round(rupees * 100);

export const fromPaise = (paise: number) => paise / 100;

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });

export const formatInr = (paise: number) => inr.format(paise / 100);
