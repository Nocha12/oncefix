/** Dates shown to customers are in the shop's time zone, Asia/Seoul. */
export const formatDate = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(date);
