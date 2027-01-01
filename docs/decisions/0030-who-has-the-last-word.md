# 0030: Who has the last word in a recovery

Status: accepted

## Context

Guardians are people whom the owner trusts. They can give a [smart account](0029-an-account-for-savings.md) a new owner. The
brief wants a waiting time, and an owner who can cancel. That is right if the guardians want to steal, or if somebody has
tricked them. But if the key was stolen, the thief is the owner for the contract, and can cancel as well, again and again.
Then the recovery would only help if the key was lost.

A contract cannot tell the two apart. Either the key has the last word, or the guardians have it. We asked, and the answer
was: all guardians together.

## Decision

- **More than half of the guardians start a recovery.** They name the same new address. It waits for seven days, and the
  owner can cancel it.
- **Once every guardian agrees, it is final.** Nobody can cancel it, and nothing leaves the account until it is over, not even
  fees. A thief cannot prevent that by cancelling early: votes stay, so the last one still counts.
- **As long as one guardian has not joined, the recovery stops nothing.** Payments and announcements work. So a part of the
  guardians can neither block the account nor keep the owner from replacing them, which takes three days and not seven.
- **Whoever wants to keep the last word can.** If the threshold is the number of guardians, no recovery is ever final. This is
  also so with one guardian or two.
- **The new owner finishes it.** That proves that the new key works. With them, everything ends that the old owner has
  announced or offered.
- **Guardians can change their mind,** also after it has become final. A vote counts for 30 days, and the new owner has 30 days
  to finish. So nobody is surprised by something that was forgotten years ago, and an account is never frozen for ever.
- **An owner is never a guardian.** Otherwise a thief would have a vote, and could prevent that all agree.
- **At most ten guardians.** The contract goes through the list, and the cost of that must stay small.

The recovery is in a contract of its own, `KiwiRecoveryModule`, and `KiwiAccount` inherits it. It is not a second contract on
the blockchain. The rules for bundlers let a new account write only to its own storage, unless somebody pays a stake for
the factory. So this is the simple way to have guardians from the first moment. And the account does not have to trust
another contract that may change its owner.

## Cost

- **All guardians together can take over the account.** They should be people who do not all know each other, and the owner
  should look at the account at least once a week.
- **Against a thief, every guardian is needed, within three days.** After that, the thief can do what they have announced. The
  real owner can cancel that, as long as they still have the key as well, so guardians can get more time.
- If one of the guardians is the thief, the others cannot make a recovery final. Then only the limits and the waiting time
  protect the account.
- Who the guardians are is public.
- Each guardian needs a little money for the fee of one transaction.
- Every network is separate. An account at the same address on two networks has to be recovered twice.
