type ST_Axis extends ST_Base :
struct
fPos:lreal;  // mm
 {attribute 'x'}
 bOk :bool:=true;
aData: array[ 0..GVL.cMax-1 ] of ST_Item ;
Action:int; Type : INT;
 AT_1 at %QX0.1:bool;
end_struct
end_type
