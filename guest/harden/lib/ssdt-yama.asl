/*
 * Yama: one ACPI thermal zone for analysis guests.
 * Real PCs expose \_TZ thermal zones, which Windows shows as MSAcpi_ThermalZoneTemperature and the
 * "Thermal Zone Information" counters; QEMU has none, and malware checks for that.
 * Temperatures are tenths of a kelvin (2732 = 0 C). Loaded with QEMU's -acpitable file=...
 */
DefinitionBlock ("ssdt-yama.aml", "SSDT", 2, "ALASKA", "A M I ", 0x01072009)
{
    Scope (\_TZ)
    {
        ThermalZone (THRM)
        {
            Name (_TZP, 0)                         // no polling needed: the value is steady
            Method (_TMP, 0, Serialized)           // about 41-44 C, varying a little per read
            {
                Local0 = Timer
                Local0 = (Local0 >> 24) & 0x1F
                Return (3142 + Local0)
            }
            Method (_CRT, 0, NotSerialized) { Return (3732) }   // 100 C
            Method (_HOT, 0, NotSerialized) { Return (3682) }   // 95 C
        }
    }
}
