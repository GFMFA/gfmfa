# Confirm issue creation when GitHub returns a number

GitHub can accept an issue before Portal records its Node Sidecar or queues notifications. Portal returns the confirmed issue number and treats the remaining work as recovery because reporting failure would invite a second creation. Portal identifies a submission by Member and request ID so a retry can recover the original result while two deliberate submissions can have identical content.

## Consequences

An interrupted GitHub response can leave the outcome unknown. Portal keeps that submission reserved because another write could duplicate a live issue. The Member may need an admin to verify the outcome before trying again.
