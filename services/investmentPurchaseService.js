const crypto = require('crypto');
const { prisma } = require('../prisma');
const {
  toIndiaMidnight,
  getTradingDates,
  getTradingEndDateForWorkingDays,
  calculateTotalProfit,
  calculateDailyProfit,
  roundToTwo,
} = require('./investmentEarnings');

function buildPortfolioPlan(transaction) {
  let details = {};
  try {
    if (transaction.investmentDetails) {
      details = typeof transaction.investmentDetails === 'string'
        ? JSON.parse(transaction.investmentDetails)
        : transaction.investmentDetails;
    }
  } catch {
    details = {};
  }

  const purchasedAt = transaction.investmentStartAt ? new Date(transaction.investmentStartAt) : new Date(transaction.createdAt);
  const expiresAt = transaction.investmentEndAt ? new Date(transaction.investmentEndAt) : new Date(details.expiresAt || purchasedAt);

  const investmentStatus = transaction.investmentStatus || 'Active';
  const availableActions = investmentStatus === 'Completed'
    ? ['Reinvest', 'Withdraw']
    : investmentStatus === 'Active'
      ? ['View Details']
      : ['View Details'];

  return {
    id: transaction.investmentPlanId || transaction.id,
    planName: transaction.investmentName || details.planName || 'Investment Plan',
    planType: details.planType || 'equity',
    amount: Number(transaction.amount || 0),
    amountLabel: details.amountLabel || `₹${Number(transaction.amount || 0).toLocaleString('en-IN')}`,
    returnLabel: details.returnLabel || 'Up to 0%',
    returnPercent: Number(transaction.returnPercent || details.returnPercent || 0),
    durationLabel: transaction.investmentDuration || details.durationLabel || '30 Working Days',
    totalReturn: Number(transaction.expectedReturn || 0),
    totalProfit: Number(transaction.totalProfit || details.totalProfit || 0),
    dailyProfit: Number(transaction.dailyProfit || details.dailyProfit || 0),
    premium: Boolean(details.premium),
    purchasedAt: purchasedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    workingDays: Number(transaction.workingDays || details.workingDays || 0),
    creditedEarnings: Number(transaction.creditedEarnings || 0),
    investmentStatus,
    availableActions,
    transactionId: transaction.transactionId,
  };
}

async function purchaseInvestment({
  userId,
  planId,
  planName,
  planType,
  amount,
  amountLabel,
  returnLabel,
  returnPercent,
  durationLabel,
  premium,
}) {
  const investmentAmount = Number(amount || 0);
  const returnPct = Number(returnPercent || 0);
  const investmentStartAt = toIndiaMidnight(new Date());
  const workingDays = 30;
  const investmentEndAt = await getTradingEndDateForWorkingDays(investmentStartAt, workingDays);
  const tradingDates = await getTradingDates(investmentStartAt, investmentEndAt);
  const totalProfit = calculateTotalProfit(investmentAmount, returnPct);
  const dailyProfit = calculateDailyProfit(totalProfit, workingDays);
  const expectedReturn = roundToTwo(investmentAmount + totalProfit);

  const transaction = await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { balance: { decrement: investmentAmount } },
    });

    return tx.transaction.create({
      data: {
        id: crypto.randomBytes(16).toString('hex'),
        type: 'investment',
        amount: investmentAmount,
        status: 'completed',
        description: `Purchased ${planName || 'Investment Plan'}`,
        transactionId: `INV-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        userId,
        investmentPlanId: planId,
        investmentName: planName,
        investmentDuration: durationLabel || '30 Working Days',
        investmentDurationDays: workingDays,
        returnPercent: returnPct,
        expectedReturn,
        totalProfit,
        dailyProfit,
        investmentStartAt,
        investmentEndAt,
        workingDays,
        creditedEarnings: 0,
        investmentStatus: 'Active',
        investmentDetails: JSON.stringify({
          planType,
          amountLabel,
          returnLabel,
          returnPercent: returnPct,
          premium,
          durationLabel: durationLabel || '30 Working Days',
          expiresAt: investmentEndAt.toISOString(),
          workingDays,
          totalProfit,
          dailyProfit,
          tradingDays: tradingDates.map((date) => date.toISOString()),
        }),
      },
    });
  });

  return transaction;
}

async function reinvestInvestment({ userId, investmentId }) {
  const investment = await prisma.transaction.findUnique({ where: { id: investmentId } });
  if (!investment || investment.userId !== userId) {
    throw new Error('Investment not found');
  }
  if (investment.investmentStatus !== 'Completed') {
    throw new Error('Only completed investments can be reinvested');
  }

  const details = typeof investment.investmentDetails === 'string'
    ? JSON.parse(investment.investmentDetails || '{}')
    : investment.investmentDetails || {};

  const reinvestAmount = Number(investment.amount || 0);
  const returnPct = Number(investment.returnPercent || details.returnPercent || 0);
  const planName = investment.investmentName || details.planName || 'Investment Plan';
  const planType = details.planType || 'equity';
  const planDurationLabel = investment.investmentDuration || details.durationLabel || '30 Working Days';
  const investmentStartAt = toIndiaMidnight(new Date());
  const workingDays = investment.investmentDurationDays || details.workingDays || 30;
  const investmentEndAt = await getTradingEndDateForWorkingDays(investmentStartAt, workingDays);
  const tradingDates = await getTradingDates(investmentStartAt, investmentEndAt);
  const totalProfit = calculateTotalProfit(reinvestAmount, returnPct);
  const dailyProfit = calculateDailyProfit(totalProfit, workingDays);
  const expectedReturn = roundToTwo(reinvestAmount + totalProfit);

  const newInvestment = await prisma.transaction.create({
    data: {
      id: crypto.randomBytes(16).toString('hex'),
      type: 'investment',
      amount: reinvestAmount,
      status: 'completed',
      description: `Reinvested ${planName}`,
      transactionId: `REINVEST-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      userId,
      investmentPlanId: investment.investmentPlanId,
      investmentName: planName,
      investmentDuration: planDurationLabel,
      investmentDurationDays: workingDays,
      returnPercent: returnPct,
      expectedReturn,
      totalProfit,
      dailyProfit,
      investmentStartAt,
      investmentEndAt,
      workingDays,
      creditedEarnings: 0,
      investmentStatus: 'Active',
      investmentDetails: JSON.stringify({
        planType,
        amountLabel: details.amountLabel || `₹${reinvestAmount.toLocaleString('en-IN')}`,
        returnLabel: details.returnLabel,
        returnPercent: returnPct,
        premium: Boolean(details.premium),
        durationLabel: planDurationLabel,
        expiresAt: investmentEndAt.toISOString(),
        workingDays,
        totalProfit,
        dailyProfit,
        tradingDays: tradingDates.map((date) => date.toISOString()),
        reinvestedFrom: investment.id,
      }),
      reinvestedFromId: investment.id,
    },
  });

  await prisma.transaction.update({
    where: { id: investment.id },
    data: {
      investmentStatus: 'Reinvested',
      referenceTxnId: newInvestment.id,
    },
  });

  return newInvestment;
}

module.exports = {
  buildPortfolioPlan,
  purchaseInvestment,
  reinvestInvestment,
};
