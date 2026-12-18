{attribute 'qualified_only'}
TYPE E_State :
(
    Idle := 0, // waiting
    Final := 10, Internal,
    Error := -1
) UINT := Idle;
END_TYPE
