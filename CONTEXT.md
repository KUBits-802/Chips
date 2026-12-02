# Chips

A just-for-fun chip wallet for one friend group that plays card games in person. The cards are physical. Chips only exist here.

## People

**Player**:
An approved member who holds a **Balance** and moves **Chips**.
_Avoid_: User, member, customer

**Admin**:
An account that manages the group and never holds a **Balance**. A person who wants to play uses a separate **Player** account.
_Avoid_: Moderator, dealer, house

**Approval**:
An **Admin** accepting a pending signup, which turns it into a **Player**.
_Avoid_: Verification, activation

**Freeze**:
An **Admin** blocking a **Player** from every chip action until unfrozen.
_Avoid_: Ban, suspend, lock

**Reason**:
The required free-text justification attached to every **Admin** action.
_Avoid_: Comment, note

## Chips and the ledger

**Chip**:
The unit of value in the group. It has no money value.
_Avoid_: Coin, credit, point, token

**Balance**:
The number of **Chips** a **Player** holds. It can never go below zero.
_Avoid_: Wallet, funds, stack

**Ledger**:
The complete record of every **Chip** movement, made of **Transactions**.
_Avoid_: Bank, history

**Transaction**:
One movement of **Chips**, recorded as balanced **Entries** that add up to zero.
_Avoid_: Transfer (that is one kind of Transaction), payment, operation

**Entry**:
One account's side of a **Transaction**: chips in or chips out.
_Avoid_: Line, posting, record

**System account**:
An account that belongs to no person: **Mint**, **Burn** or **Escrow**.
_Avoid_: House, bank

**Mint**:
The **System account** that new **Chips** come from (rewards, grants, prizes, season start).
_Avoid_: Faucet, bank

**Burn**:
The **System account** that removed **Chips** go to (admin removals, season end).
_Avoid_: Sink, trash

**Escrow**:
The **System account** holding **Entry fees** until a **Challenge** is settled.
_Avoid_: Holding, vault

**Grant**:
An **Admin** giving a **Player** chips from **Mint**.
_Avoid_: Bonus, adjustment

**Removal**:
An **Admin** taking chips from a **Player** into **Burn**.
_Avoid_: Fine, deduction, adjustment

**Reversal**:
A new **Transaction** that exactly undoes an earlier one. Nothing in the **Ledger** is ever edited.
_Avoid_: Undo, refund, rollback, edit

## Seasons

**Season**:
A competition period that starts every **Player** at the same **Balance** and ends with **Final standings**.
_Avoid_: Challenge, round, game, session

**Starting balance**:
The number of **Chips** every **Player** receives when a **Season** starts.
_Avoid_: Buy-in, stack

**Final standings**:
The archived ranking of **Balances** at the moment a **Season** ended.
_Avoid_: Results, hall of fame

## Moving chips between players

**Transfer**:
A **Player** sending **Chips** directly to another **Player**.
_Avoid_: Payment, send, gift

**Game transfer**:
A **Transfer** that settles a physical hand, labelled with a **Game tag**.
_Avoid_: Bet, wager, pot

**Game tag**:
The name of the game a **Game transfer** settles, typed freely by the **Player** (for example poker or Kongkang). Tags that differ only in letter case are the same game.
_Avoid_: Category, game type

**Tip**:
A **Transfer** with a message that appears in the public **Tip feed**.
_Avoid_: Gift, donation

**Payment request**:
A **Requester** asking one or more **Payers** for **Chips** after a hand. Each **Payer** settles their own share separately.
_Avoid_: Invoice, bill, debt

**Requester**:
The **Player** who creates a **Payment request**, usually the winner of the hand.
_Avoid_: Winner, creditor

**Payer**:
A **Player** asked to pay a **Payment request**.
_Avoid_: Loser, debtor

## Loans

**Loan contract**:
A signed agreement under which a **Lender** gives a **Borrower** a **Principal** to be repaid as the **Total owed**. Its terms are frozen once signed.
_Avoid_: Loan offer (that is a contract not yet signed), debt, IOU

**Lender**:
The **Player** who offers the **Principal**.
_Avoid_: Creditor, bank

**Borrower**:
The **Player** who signs and receives the **Principal**.
_Avoid_: Debtor

**Principal**:
The number of **Chips** lent.
_Avoid_: Amount, loan size

**Interest**:
A flat percentage of the **Principal**, from 0 to 50%, added once. It never grows over time.
_Avoid_: Fee, rate

**Total owed**:
**Principal** plus **Interest**: what the **Borrower** must repay.
_Avoid_: Debt, balance due

**Repayment**:
A **Borrower** paying back part or all of the **Total owed**.
_Avoid_: Installment, payback

**Overdue**:
A **Loan contract** past its due date with something still left to repay.
_Avoid_: Defaulted, late

**Written off**:
A **Loan contract** closed unpaid because its **Season** ended.
_Avoid_: Forgiven, cancelled, defaulted

## Rewards and challenges

**Daily reward**:
**Chips** a **Player** claims once per Bangkok calendar day, growing with their **Streak**.
_Avoid_: Login bonus, daily login, allowance

**Streak**:
The number of consecutive Bangkok calendar days on which a **Player** claimed the **Daily reward**. It carries over between **Seasons**.
_Avoid_: Combo, chain

**Challenge**:
An **Admin**-created typing contest where **Players** compete for a **Prize**.
_Avoid_: Season, quest, tournament, game

**Async challenge**:
A **Challenge** open for a time window in which each entrant makes one **Attempt** whenever they like.
_Avoid_: Offline challenge

**Live race**:
A **Challenge** where every entrant starts typing at the same moment, and the first fully accurate finisher wins.
_Avoid_: Realtime challenge, sprint

**Attempt**:
One entrant's single typing run in a **Challenge**.
_Avoid_: Try, run, submission

**Entry fee**:
**Chips** a **Player** pays into **Escrow** to join a **Challenge**.
_Avoid_: Buy-in, ante, stake

**Pot**:
All **Entry fees** held in **Escrow** for one **Challenge**. The winner receives all of it.
_Avoid_: Jackpot, pool

**Prize**:
**Chips** from **Mint** paid to a **Challenge** winner, in addition to the **Pot**.
_Avoid_: Reward, bounty

## Transparency

**Audit event**:
A permanent record of one action (chip or non-chip), with who did it and when. It is never edited or deleted.
_Avoid_: Log line, activity

**Audit log**:
The public list of every **Audit event**, visible to every **Player** and **Admin**.
_Avoid_: History, activity feed

**Tip feed**:
The public list of **Tips**.
_Avoid_: Audit log, wall

**Leaderboard**:
The current ranking of **Players**, by **Balance** or by another tab (game winnings, **Challenge** wins, **Streak**).
_Avoid_: Final standings (that is the archived end-of-season version), ranking
