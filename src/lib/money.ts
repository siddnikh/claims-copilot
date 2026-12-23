export const toPaise = (rupees: number) => Math.round(rupees * 100);

export const fromPaise = (paise: number) => paise / 100;

const whole = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const withPaise = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// "₹1,23,456", or "₹1,23,456.50" when there are paise. Negative amounts use a true minus sign.
export const formatInr = (paise: number) => {
  const abs = Math.abs(paise);
  const body = abs % 100 === 0 ? whole.format(abs / 100) : withPaise.format(abs / 100);
  return `${paise < 0 ? "−" : ""}₹${body}`;
};
