TYPE ST_Axis EXTENDS ST_Base :
STRUCT
    fPos : LREAL; // mm
    {attribute 'x'}
    bOk   : BOOL := TRUE;
    aData : ARRAY[0..GVL.cMax - 1] OF ST_Item;
    Action : INT; Type : INT;
    AT_1 AT %QX0.1 : BOOL;
END_STRUCT
END_TYPE
